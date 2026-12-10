import { type Hash, type Hex, type Log, formatLog, parseEventLogs, toHex } from "viem";
import { nameOf } from "./cards.ts";
import { freshBlockNumber, giftCardsAbi, giftCardsAddress, publicClient } from "./chain.ts";

export type HistoryEntry = {
  type: "ISSUE" | "TRANSFER" | "REDEEM";
  uuid: Hex;
  from: string;
  to: string | null;
  value?: bigint;
  blockNumber: bigint;
  timestamp: Date;
  txHash: Hash;
  opId: string;
};

const CHUNK = 10_000n;

export async function getHistory(uuid: Hex): Promise<HistoryEntry[]> {
  const address = giftCardsAddress();
  const abi = giftCardsAbi();
  const fromBlock = await publicClient.readContract({ address, abi, functionName: "deploymentBlock" }).catch(() => {
    throw new Error(
      `Kontrakt ${address} nie ma deploymentBlock (stara wersja) – wdróż nową: npm run deploy -- --reset`,
    );
  });
  const toBlock = await freshBlockNumber();

  const logs = [];
  for (let start = fromBlock; start <= toBlock; start += CHUNK) { 
    const end = start + CHUNK - 1n < toBlock ? start + CHUNK - 1n : toBlock;
    logs.push(...(await eventsIn(uuid, start, end)));
  }
  logs.sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );

  const timestamps = new Map<bigint, Date>();
  for (const blockNumber of new Set(logs.map((l) => l.blockNumber))) {
    const block = await publicClient.getBlock({ blockNumber });
    timestamps.set(blockNumber, new Date(Number(block.timestamp) * 1000));
  }

  return logs.map((log) => {
    const common = {
      uuid,
      blockNumber: log.blockNumber,
      timestamp: timestamps.get(log.blockNumber)!,
      txHash: log.transactionHash,
      opId: `${log.transactionHash}:${log.logIndex}`,
    };
    switch (log.eventName) {
      case "Issued":
        return { ...common, type: "ISSUE", from: nameOf(log.args.issuer), to: nameOf(log.args.recipient), value: log.args.value };
      case "Transferred":
        return { ...common, type: "TRANSFER", from: nameOf(log.args.from), to: nameOf(log.args.to) };
      case "Redeemed":
        return { ...common, type: "REDEEM", from: nameOf(log.args.owner), to: null };
    }
  });
}

async function eventsIn(uuid: Hex, fromBlock: bigint, toBlock: bigint): Promise<ReturnType<typeof parse>> {
  try {
    const logs = await publicClient.request({
      method: "eth_getLogs",
      params: [{ address: giftCardsAddress(), topics: [null, uuid], fromBlock: toHex(fromBlock), toBlock: toHex(toBlock) }],
    });
    return parse(logs.map((log) => formatLog(log)));
  } catch (err) {
    if (toBlock <= fromBlock) throw err;
    const mid = (fromBlock + toBlock) / 2n;
    return [...(await eventsIn(uuid, fromBlock, mid)), ...(await eventsIn(uuid, mid + 1n, toBlock))];
  }
}

function parse(logs: Log[]) {
  return parseEventLogs({ abi: giftCardsAbi(), logs, strict: true });
}
