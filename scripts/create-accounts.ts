/** Generuje lokalne klucze Alice, Bob, Charlie w wallets/<name>.key (nie nadpisuje istniejących). */
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

for (const user of ["alice", "bob", "charlie"]) {
  const file = fileURLToPath(new URL(`../wallets/${user}.key`, import.meta.url));
  if (existsSync(file)) {
    console.log(`${user.padEnd(8)} (istnieje) – pomijam`);
    continue;
  }
  const key = generatePrivateKey();
  writeFileSync(file, key + "\n", { mode: 0o600 });
  console.log(`${user.padEnd(8)} ${privateKeyToAccount(key).address}`);
}
console.log("\nZasil te adresy testowym ETH z kranu (faucet), żeby mogły płacić za gas.");
