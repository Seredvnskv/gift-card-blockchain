/**
 * Wspólna konfiguracja klientów blockchain dla aplikacji (CLI / skrypty).
 *
 * - `publicClient` używa transportu `fallback` z dwoma niezależnymi RPC (R12):
 *   gdy RPC nr 1 jest niedostępny, zapytania i transakcje idą przez RPC nr 2.
 * - `rpcClients` to osobne klienty na każde RPC – do niezależnego odczytu
 *   i porównania stanu (R10, R11, R14).
 */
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

/** Kto może podpisać transakcję: jeden z użytkowników albo deployer (wydawca kart / „sklep”). */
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

/** Osobny klient na każde RPC – do niezależnej weryfikacji stanu. */
export const rpcClients = rpcUrls.map((url) => createPublicClient({ chain, transport: http(url) }));

/*
 * Świeży widok stanu.
 *
 * Dostawcy RPC mają za jednym adresem wiele serwerów, z których część bywa o blok czy dwa w tyle.
 * Zwykły odczyt „najnowszego” stanu mógłby wtedy pokazać stan sprzed chwili (np. „karta nie istnieje”
 * tuż po jej wydaniu) albo nieaktualny nonce. Dlatego:
 *  - pytamy oba RPC o numer bloku i bierzemy największy,
 *  - odczyt/symulację wykonujemy dokładnie w tym bloku (jeśli trafiony serwer go jeszcze nie ma,
 *    zwróci błąd – wtedy czekamy chwilę i ponawiamy),
 *  - nonce bierzemy jako największy z obu RPC.
 */

/** Najnowszy numer bloku znany któremukolwiek z RPC. */
export async function freshBlockNumber(): Promise<bigint> {
  const numbers = await fulfilled(rpcClients.map((c) => c.getBlockNumber({ cacheTime: 0 })));
  return numbers.reduce((a, b) => (a > b ? a : b));
}

/**
 * Wykonuje odczyt `read(blockNumber)` w świeżym bloku (nie starszym niż `minBlock`).
 * Ponawia przy błędach serwera; odrzucenie przez kontrakt (revert) przekazuje dalej od razu.
 */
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

/** Następny wolny nonce konta – największy z obu RPC (łącznie z transakcjami oczekującymi). */
export async function freshNonce(address: Address): Promise<number> {
  const nonces = await fulfilled(
    rpcClients.map((c) => c.getTransactionCount({ address, blockTag: "pending" })),
  );
  return Math.max(...nonces);
}

/** Wyniki zapytań, które się udały (niedostępne RPC pomijamy – R12). */
async function fulfilled<T>(promises: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(promises);
  const values = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (values.length === 0) throw new Error("Żadne z RPC nie odpowiada");
  return values;
}

/**
 * Portfel, który podpisuje transakcje kluczem danej osoby.
 * Klucze użytkowników leżą lokalnie w wallets/<user>.key (R7), klucz deployera w .env.
 */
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
  // Fallback: adres zapisany przez Hardhat Ignition podczas deployu.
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
