import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type Address,
  type Chain,
  type EIP1193RequestFn,
  type Hex,
  type Transport,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createTransport,
  createWalletClient,
  fallback,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import type { GiftCards$Type } from "../artifacts/contracts/GiftCards.sol/artifacts.d.ts";

export const USERS = ["alice", "bob", "charlie"] as const;
export type UserName = (typeof USERS)[number];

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

/*
 * R12 – odłączanie RPC w działającej aplikacji (polecenie `rpc off|on <n>`).
 * Odłączone RPC nie dostaje żadnego żądania: transport rzuca błąd od razu, a fallback
 * przechodzi do następnego punktu dostępu. Zapamiętujemy też, które RPC wysłało transakcję.
 */
const rpcEnabled = rpcUrls.map(() => true);
let lastSendIndex: number | null = null;

export function setRpcEnabled(index: number, on: boolean) {
  rpcEnabled[index] = on;
}

export function isRpcEnabled(index: number): boolean {
  return rpcEnabled[index];
}

/** Opis RPC, które obsłużyło ostatnie wysłanie transakcji, np. „RPC 2 (eth-sepolia.g.alchemy.com)”. */
export function lastSendRpc(): string | null {
  return lastSendIndex === null ? null : rpcLabel(lastSendIndex);
}

export function rpcLabel(index: number): string {
  return `RPC ${index + 1} (${new URL(rpcUrls[index]).host})`;
}

function switchable(index: number): Transport {
  const inner = http(rpcUrls[index]);
  return (params) => {
    const rpc = inner(params);
    return createTransport(
      {
        key: `rpc${index + 1}`,
        name: `RPC ${index + 1}`,
        type: "switchable",
        retryCount: 0, // ponawianie robi już wewnętrzny transport http
        request: (async (args: { method: string; params?: unknown }) => {
          if (!rpcEnabled[index]) throw new Error(`RPC ${index + 1} odłączone (rpc on ${index + 1})`);
          const result = await rpc.request(args as never);
          if (args.method === "eth_sendRawTransaction") lastSendIndex = index;
          return result;
        }) as EIP1193RequestFn,
      },
      rpc.value,
    );
  };
}

export const transport = fallback(rpcUrls.map((_, i) => switchable(i)));

export const publicClient = createPublicClient({ chain, transport });

export const rpcClients = rpcUrls.map((_, i) => createPublicClient({ chain, transport: switchable(i) }));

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

/** Portfel deployera („sklepu”, wydawcy kart) – jego klucz jest w .env. */
export function deployerWallet() {
  return walletFromKey(requireEnv("DEPLOYER_PRIVATE_KEY") as Hex);
}

/**
 * Portfel użytkownika z klucza odszyfrowanego przez CLI po podaniu hasła (src/keystore.ts).
 * Aplikacja sama nie czyta kluczy użytkowników – dostaje klucz tylko na czas jednego podpisu.
 */
export function userWallet(privateKey: Hex) {
  return walletFromKey(privateKey);
}

export type Wallet = ReturnType<typeof walletFromKey>;

function walletFromKey(key: Hex) {
  return createWalletClient({ account: privateKeyToAccount(key), chain, transport });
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
