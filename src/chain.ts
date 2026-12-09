import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type Address,
  type Chain,
  type Hex,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  fallback,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import type { GiftCards$Type } from "../artifacts/contracts/GiftCards.sol/artifacts.d.ts";

export const USERS = ["alice", "bob", "charlie"] as const;
export type UserName = (typeof USERS)[number];

export type Actor = UserName | "deployer";

export function isUser(name: string): name is UserName {
  return (USERS as readonly string[]).includes(name);
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Brak zmiennej środowiskowej ${name} (zob. .env.example)`);
  return value;
}

export const chain: Chain = sepolia;

export const rpcUrls = [requireEnv("RPC_URL_1"), requireEnv("RPC_URL_2")];

export const transport = fallback(rpcUrls.map((url) => http(url)));

export const publicClient = createPublicClient({ chain, transport });

export const rpcClients = rpcUrls.map((url) => createPublicClient({ chain, transport: http(url) }));

export async function freshBlockNumber(): Promise<bigint> {
  const numbers = await fulfilled(rpcClients.map((c) => c.getBlockNumber({ cacheTime: 0 })));
  return numbers.reduce((a, b) => (a > b ? a : b));
}

export async function readFresh<T>(read: (blockNumber: bigint) => Promise<T>, minBlock = 0n): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const latest = await freshBlockNumber();
      return await read(latest > minBlock ? latest : minBlock);
    } catch (err) {
      const isRevert = err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError);
      if (isRevert || attempt >= 10) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

export async function freshNonce(address: Address): Promise<number> {
  const nonces = await fulfilled(
    rpcClients.map((c) => c.getTransactionCount({ address, blockTag: "pending" })),
  );
  return Math.max(...nonces);
}

async function fulfilled<T>(promises: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(promises);
  const values = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (values.length === 0) throw new Error("Żadne z RPC nie odpowiada");
  return values;
}

export function walletFor(who: Actor) {
  const account = privateKeyToAccount(who === "deployer" ? deployerKey() : userKey(who));
  return createWalletClient({ account, chain, transport });
}

function userKey(user: UserName): Hex {
  const keyFile = fileURLToPath(new URL(`../wallets/${user}.key`, import.meta.url));
  if (!existsSync(keyFile)) throw new Error(`Brak klucza ${keyFile} – uruchom npm run accounts:create`);
  return readFileSync(keyFile, "utf8").trim() as Hex;
}

function deployerKey(): Hex {
  return requireEnv("DEPLOYER_PRIVATE_KEY") as Hex;
}

export function giftCardsAddress(): Address {
  if (process.env.GIFTCARDS_ADDRESS) return process.env.GIFTCARDS_ADDRESS as Address;
  const file = fileURLToPath(
    new URL(`../ignition/deployments/chain-${chain.id}/deployed_addresses.json`, import.meta.url),
  );
  if (!existsSync(file)) throw new Error("Nie znaleziono adresu kontraktu – ustaw GIFTCARDS_ADDRESS lub zrób deploy");
  return JSON.parse(readFileSync(file, "utf8"))["GiftCardsModule#GiftCards"];
}

export function giftCardsAbi(): GiftCards$Type["abi"] {
  const file = fileURLToPath(new URL("../artifacts/contracts/GiftCards.sol/GiftCards.json", import.meta.url));
  if (!existsSync(file)) throw new Error("Brak artefaktów – uruchom npm run compile");
  return JSON.parse(readFileSync(file, "utf8")).abi;
}
