import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FetchRequest, formatEther, JsonRpcProvider } from "ethers";
import { readPassword } from "./input.js";
import { createWalletInteractive, walletAddress } from "./wallet.js";

export const DEMO_USERS = ["alice", "bob", "charlie"] as const;
export type Addresses = Record<typeof DEMO_USERS[number], string>;
type Log = (message: string) => void;

export async function ensureDemoWallets(
  directory = "wallets",
  askPassword = readPassword,
  log: Log = console.log,
): Promise<Addresses> {
  const addresses = {} as Addresses;
  for (const name of DEMO_USERS) {
    try {
      addresses[name] = await walletAddress(name, directory);
      log(`EXISTS ${name}: ${addresses[name]}`);
    } catch (error) {
      // An unreadable or damaged wallet must never be treated as missing.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      addresses[name] = (await createWalletInteractive(name, directory, askPassword)).address;
      log(`CREATED ${name}: ${addresses[name]}`);
    }
  }
  return addresses;
}

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new Error("Użycie: npm.cmd run setup:wallets");
  if (existsSync(".env")) process.loadEnvFile(".env");
  const addresses = await ensureDemoWallets();
  console.log("Instrukcja ręcznego zasilenia portfeli: README.md, sekcja Ręczne zasilenie testowym ETH.");
  const rpc = process.env.SEPOLIA_RPC_URL_1?.trim();
  if (!rpc) {
    console.log("Portfele gotowe. Uzupełnij SEPOLIA_RPC_URL_1 w .env, aby wyświetlić salda.");
    return;
  }
  if (new URL(rpc).protocol !== "https:") throw new Error("RPC musi korzystać z HTTPS.");
  const request = new FetchRequest(rpc);
  request.timeout = 15_000;
  const provider = new JsonRpcProvider(request, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
  try {
    if ((await provider.getNetwork()).chainId !== 11155111n) {
      throw new Error("Odczyt sald wymaga Ethereum Sepolia (11155111).");
    }
    for (const name of DEMO_USERS) {
      const balance = await provider.getBalance(addresses[name]);
      console.log(`${name}: ${formatEther(balance)} testowego ETH`);
    }
  } finally {
    provider.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    // RPC errors may contain API keys; do not print them.
    const message = error instanceof Error ? error.message : "";
    const safe = /^(Użycie:|Hasło |Hasła |Portfel |Nazwa:|RPC musi |Odczyt sald |Hasło wpisz)/.test(message);
    console.error(`FAILED: ${safe ? message : "Sprawdź połączenie RPC i pliki portfeli."}`);
    process.exitCode = 1;
  });
}
