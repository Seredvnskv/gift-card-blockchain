import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout, env } from "node:process";
import process from "node:process";
import { Contract, FetchRequest, JsonRpcProvider, getAddress, isError, ZeroAddress } from "ethers";
import type { JsonRpcSigner, TransactionResponse } from "ethers";
import { parseAmount, uuidToBytes16 } from "./input.ts";

const color = (text: string, code: number) => stdout.isTTY && env.NO_COLOR === undefined
  ? `\x1b[${code}m${text}\x1b[0m` : text;
function result(operation: string, outcome: "SUCCESS" | "REJECTED" | "FAILED") {
  console.log(`\n  ${operation.toUpperCase()} · ${color(outcome, outcome === "SUCCESS" ? 32 : 31)}`);
}
function panel(lines: string[], status?: string) {
  // Keep the entire value even for the largest uint256 and narrow terminals.
  const length = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "").length;
  const width = Math.max(54, ...lines.map(line => length(line) + 4));
  const framed = stdout.isTTY && (stdout.columns ?? 0) >= width + 4;
  if (framed) console.log(`  ╭${"─".repeat(width)}╮`);
  for (const line of lines) {
    const displayed = status && line === status ? color(line, status === "ACTIVE" ? 32 : 33) : line;
    console.log(framed ? `  │  ${displayed}${" ".repeat(width - length(line) - 2)}│` : `  ${displayed}`);
  }
  if (framed) console.log(`  ╰${"─".repeat(width)}╯`);
}
const commands = [
  ["help", "Full command reference", "help"],
  ["users", "List public local wallet addresses", "users"],
  ["use <Alice|Bob|Charlie>", "Select transaction signer", "use Alice"],
  ["whoami", "Show current wallet", "whoami"],
  ["issue <user> <PLN>", "Issue a card; positive whole PLN only", "issue Alice 100"],
  ["get <UUID>", "Read card through RPC; no signer needed", "get 550e8400-e29b-41d4-a716-446655440000"],
  ["transfer <UUID> <user>", "Transfer to a local user", "transfer 550e8400-e29b-41d4-a716-446655440000 Bob"],
  ["redeem <UUID>", "Redeem once", "redeem 550e8400-e29b-41d4-a716-446655440000"],
  ["exit", "Close session", "exit"],
] as const;
function help(full = true) {
  for (const [syntax, description, example] of commands) {
    console.log(`  ${syntax.padEnd(27)} ${description}`);
    if (full) console.log(`    Example: ${example}`);
  }
}
function reason(error: unknown): string {
  if (isError(error, "CALL_EXCEPTION")) return error.reason ?? error.shortMessage;
  if (error instanceof Error) return error.message;
  return String(error);
}
class InputError extends Error {}

async function main() {
  // A fixed network prevents background retries before startup validation.
  const rpc = new FetchRequest("http://127.0.0.1:8545");
  rpc.timeout = 5_000;
  const provider = new JsonRpcProvider(rpc, 31337, {
    staticNetwork: true, cacheTimeout: -1,
  });
  provider.pollingInterval = 300;
  let readline: ReturnType<typeof createInterface> | undefined;
  let closed = false;
  const closeInput = () => { closed = true; readline?.close(); };
  try {
    let contract: Contract;
    let address: string;
    const names = ["Alice", "Bob", "Charlie"] as const;
    const users: { name: string; address: string; signer: JsonRpcSigner }[] = [];
    try {
      const deployment = JSON.parse(await readFile(new URL("../deployment.local.json", import.meta.url), "utf8"));
      address = getAddress(deployment.address);
      if (address === ZeroAddress || String(deployment.chainId) !== "31337") {
        throw new Error("Invalid local deployment address or chain ID");
      }
      if (BigInt(await provider.send("eth_chainId", [])) !== 31337n) throw new Error("Expected chain ID 31337");
      if (await provider.getCode(address) === "0x") throw new Error("No contract code at deployment address");
      const artifact = JSON.parse(await readFile(new URL("../artifacts/contracts/GiftCards.sol/GiftCards.json", import.meta.url), "utf8"));
      contract = new Contract(address, artifact.abi, provider);
      for (let index = 0; index < names.length; index++) {
        const signer = await provider.getSigner(index);
        const userAddress = getAddress(await signer.getAddress());
        if (userAddress === ZeroAddress || users.some(user => user.address === userAddress)) {
          throw new Error("Expected three distinct nonzero local accounts");
        }
        users.push({ name: names[index], address: userAddress, signer });
      }
    } catch (error) {
      result("startup", "FAILED");
      console.log(`  Reason: ${reason(error)}\n  Start npm run node in terminal 1, then npm run deploy and npm run cards in terminal 2.`);
      process.exitCode = 1;
      return;
    }
    panel([color("G I F T C H A I N", 36), "Digital Gift Cards", "Network: Hardhat Local · 31337", "Connection: CONNECTED", "Wallet: Not selected"]);
    console.log(`  Contract: ${address}\n`);
    help(false);
    let active: (typeof users)[number] | undefined;
    const user = (name: string) => {
      const found = users.find(value => value.name === name);
      if (!found) throw new InputError("User must be Alice, Bob or Charlie (case sensitive)");
      return found;
    };
    async function showCard(uuid: string, operation?: string) {
      // This call always reads blockchain state, including after rejected operations.
      const card = await contract.getGiftCard(uuidToBytes16(uuid));
      const ownerName = users.find(value => value.address === card.owner)?.name ?? "Unknown";
      const status = card.status === 0n ? "ACTIVE" : "REDEEMED";
      if (operation) result(operation, "SUCCESS");
      panel(["GIFT CARD", status, "", `${card.amountPln} PLN`, `Owner: ${ownerName}`], status);
      console.log(`  UUID:    ${uuid.toLowerCase()}\n  Address: ${card.owner}`);
    }
    async function refresh(uuid: string) {
      try { await showCard(uuid); }
      catch (error) {
        result("state read", "FAILED");
        console.log(`  UUID: ${uuid}\n  On-chain state unavailable: ${reason(error)}`);
      }
    }
    readline = createInterface({ input: stdin, output: stdout });
    readline.on("close", () => { closed = true; });
    readline.on("SIGINT", closeInput);
    process.on("SIGINT", closeInput);
    while (!closed) {
      let line: string;
      try { line = await readline.question(color(active ? `giftchain / ${active.name} > ` : "giftchain > ", 36)); }
      catch (error) { if (closed) break; throw error; }
      const tokens = line.trim().split(/\s+/);
      if (!line.trim()) continue;
      const [command, ...args] = tokens;
      let uuid: string | undefined;
      let hash: string | undefined;
      let confirmed = false;
      try {
        const entry = commands.find(([syntax]) => syntax.split(" ")[0] === command);
        if (!entry) throw new InputError("Unknown command. Use help");
        const expected = entry[0].split(" ").length - 1;
        if (args.length !== expected) throw new InputError(`Syntax: ${entry[0]}`);
        if (command === "exit") { closeInput(); continue; }
        if (command === "help") { help(); continue; }
        if (command === "users") {
          for (const value of users) console.log(`  ${value.name}: ${value.address}`);
          continue;
        }
        if (command === "use") {
          active = user(args[0]);
          console.log(`  Wallet selected: ${active.name}\n  Address: ${active.address}`);
          continue;
        }
        if (command === "whoami") {
          console.log(active ? `  ${active.name}: ${active.address}` : "  Wallet: Not selected");
          continue;
        }
        if (command !== "issue") {
          uuidToBytes16(args[0]);
          uuid = args[0].toLowerCase();
        }
        if (command === "get") {
          await showCard(uuid!, command);
          continue;
        }
        if (!active) throw new InputError("Select a signer first: use Alice (or Bob / Charlie)");
        const signed = contract.connect(active.signer);
        let send: () => Promise<TransactionResponse>;
        if (command === "issue") {
          const recipient = user(args[0]);
          const amount = parseAmount(args[1]);
          uuid = randomUUID();
          console.log(`  Requested by: ${active.name} → ${recipient.name}`);
          send = () => signed.getFunction("issue")(uuidToBytes16(uuid!), recipient.address, amount);
        } else if (command === "transfer") {
          const recipient = user(args[1]);
          console.log(`  Requested by: ${active.name} → ${recipient.name}`);
          send = () => signed.getFunction("transfer")(uuidToBytes16(uuid!), recipient.address);
        } else {
          console.log(`  Requested by: ${active.name}`);
          send = () => signed.getFunction("redeem")(uuidToBytes16(uuid!));
        }
        const tx = await send();
        hash = tx.hash;
        console.log(`  Transaction: ${hash}\n  ${color("Waiting for confirmation...", 33)}`);
        const receipt = await tx.wait(1, 60_000);
        if (!receipt) throw new Error("Confirmation unavailable");
        confirmed = true;
        result(command, receipt.status === 1 ? "SUCCESS" : "REJECTED");
        if (receipt.status !== 1) console.log("  Reason: Transaction reverted");
        await refresh(uuid!);
      } catch (error) {
        // A confirmed revert is distinct from a network failure after submission.
        const reverted = isError(error, "CALL_EXCEPTION") && (!hash || error.receipt?.status === 0);
        const rejected = reverted || error instanceof InputError ||
          (error instanceof Error && /^(Amount|Use a full UUID|Zero UUID)/.test(error.message));
        result(command, rejected ? "REJECTED" : "FAILED");
        console.log(`  Reason: ${reason(error)}`);
        if (hash) {
          console.log(`  Transaction: ${hash}`);
          if (!reverted && !confirmed) console.log("  Outcome unconfirmed. Check this hash before sending another transaction; no automatic retry.");
        }
        if (uuid) {
          console.log("  CURRENT ON-CHAIN STATE");
          await refresh(uuid);
        }
      }
    }
    console.log("\n  Session closed.");
  } finally {
    process.off("SIGINT", closeInput);
    readline?.close();
    provider.destroy();
  }
}

main().catch(error => {
  result("session", "FAILED");
  console.error(`  Reason: ${reason(error)}`);
  process.exitCode = 1;
});
