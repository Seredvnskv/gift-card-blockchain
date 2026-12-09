/**
 * Generuje klucz konta deployera i zapisuje go w .env jako DEPLOYER_PRIVATE_KEY.
 * Nie nadpisuje istniejącego klucza – żeby wygenerować nowy, usuń wartość z .env.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
const exampleFile = fileURLToPath(new URL("../.env.example", import.meta.url));

if (!existsSync(envFile)) writeFileSync(envFile, readFileSync(exampleFile, "utf8"));
const env = readFileSync(envFile, "utf8");

const line = /^DEPLOYER_PRIVATE_KEY=(.*)$/m;
const current = env.match(line)?.[1].trim() ?? "";

if (/^0x[0-9a-fA-F]{64}$/.test(current)) {
  const { address } = privateKeyToAccount(current as Hex);
  console.log(`Deployer już istnieje – pomijam.\nAdres: ${address}`);
  process.exit(0);
}

const key = generatePrivateKey();
const entry = `DEPLOYER_PRIVATE_KEY=${key}`;
writeFileSync(envFile, line.test(env) ? env.replace(line, entry) : `${env.trimEnd()}\n${entry}\n`);

console.log(`Zapisano DEPLOYER_PRIVATE_KEY w .env.\nAdres deployera: ${privateKeyToAccount(key).address}`);
console.log("Zasil ten adres testowym ETH na Ethereum Sepolia (faucet), żeby mógł zapłacić za deploy.");
