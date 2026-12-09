/**
 * Publiczne adresy użytkowników (users.json). Aplikacja zna tylko adresy – klucze prywatne
 * są w zaszyfrowanych portfelach użytkowników (src/keystore.ts), poza projektem.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Address, getAddress, isAddressEqual } from "viem";
import { type UserName, USERS, deployerWallet } from "./chain.ts";

const FILE = fileURLToPath(new URL("../users.json", import.meta.url));

function load(): Partial<Record<UserName, Address>> {
  return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
}

export function saveUserAddress(user: UserName, address: Address) {
  writeFileSync(FILE, JSON.stringify({ ...load(), [user]: getAddress(address) }, null, 2) + "\n");
}

export function addressOf(user: UserName): Address {
  const address = load()[user];
  if (!address) throw new Error(`Nieznany adres użytkownika ${user} – utwórz portfel: wallet create ${user}`);
  return address;
}

/** Nazwa (alice / bob / charlie / deployer) dla adresu albo sam adres, jeśli nieznany. */
export function nameOf(address: Address): string {
  const users = load();
  for (const user of USERS) {
    const known = users[user];
    if (known && isAddressEqual(address, known)) return user;
  }
  if (isAddressEqual(address, deployerWallet().account.address)) return "deployer";
  return address;
}
