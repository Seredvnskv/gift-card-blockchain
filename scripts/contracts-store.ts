import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isAddress, isHexString } from "ethers";

export type SavedContract = {
  address: string;
  transactionHash: string;
  deployer: string;
  blockNumber: number;
  chainId: number;
  network: "demo" | "sepolia";
  sessionId?: string;
  savedAt: string;
};

export class ContractsStore {
  readonly file: string;
  private pending: Promise<void> = Promise.resolve();

  constructor(file = "state/contracts.json") {
    this.file = resolve(file);
  }

  private async read(): Promise<SavedContract[]> {
    let text: string;
    try { text = await readFile(this.file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records = JSON.parse(text);
    if (!Array.isArray(records) || !records.every((record) =>
      record && isAddress(record.address) && isAddress(record.deployer)
      && isHexString(record.transactionHash, 32) && Number.isSafeInteger(record.blockNumber)
      && Number.isSafeInteger(record.chainId) && ["demo", "sepolia"].includes(record.network))) {
      throw new Error("Nieprawidłowa historia kontraktów w state/contracts.json.");
    }
    return records;
  }

  save(record: SavedContract): Promise<SavedContract> {
    const operation = this.pending.then(async () => {
      const records = await this.read();
      const existing = records.find((item) => item.chainId === record.chainId
        && item.network === record.network && item.sessionId === record.sessionId
        && item.transactionHash.toLowerCase() === record.transactionHash.toLowerCase());
      if (existing) return existing;
      records.push(record);
      await mkdir(dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(records, null, 2) + "\n", { flag: "wx" });
        await rename(temporary, this.file);
      } finally {
        await rm(temporary, { force: true });
      }
      return record;
    });
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  async latest(network: SavedContract["network"], chainId: number, sessionId?: string): Promise<SavedContract | null> {
    await this.pending;
    const records = await this.read();
    return records.filter((record) => record.network === network && record.chainId === chainId
      && (network !== "demo" || record.sessionId === sessionId)).at(-1) ?? null;
  }
}
