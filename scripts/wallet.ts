import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getAddress, Wallet } from "ethers";
import { readPassword } from "./input.js";

export function walletPath(name: string, directory = "wallets"): string {
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) {
    throw new Error("Nazwa: 1–32 małe litery, cyfry, _ lub -, zaczynając od litery.");
  }
  return resolve(directory, `${name}-wallet.json`);
}

export async function createWallet(name: string, password: string, directory = "wallets") {
  const file = walletPath(name, directory);
  if (!password) throw new Error("Hasło nie może być puste.");
  const wallet = Wallet.createRandom();
  const encrypted = await wallet.encrypt(password);
  await mkdir(resolve(directory), { recursive: true });
  // Exclusive creation protects existing wallets, even if two processes race.
  try {
    await writeFile(file, encrypted + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Portfel ${name} już istnieje; nie został nadpisany.`);
    }
    throw error;
  }
  return { address: wallet.address, file };
}

export async function walletAddress(name: string, directory = "wallets"): Promise<string> {
  const data = JSON.parse(await readFile(walletPath(name, directory), "utf8"));
  return getAddress(`0x${data.address}`);
}

export async function createWalletInteractive(
  name: string,
  directory = "wallets",
  askPassword = readPassword,
) {
  const password = await askPassword(`Hasło do portfela ${name}: `);
  if (!password) throw new Error("Hasło nie może być puste.");
  return createWallet(name, password, directory);
}

async function main(): Promise<void> {
  const [command, name, ...extra] = process.argv.slice(2);
  if (!name || extra.length || !["create", "address"].includes(command)) {
    throw new Error("Użycie: npm.cmd run wallet -- create|address alice|bob|charlie");
  }
  walletPath(name);
  if (command === "address") {
    console.log(`${name}: ${await walletAddress(name)}`);
    return;
  }

  const wallet = await createWalletInteractive(name);
  console.log(`SUCCESS: utworzono portfel ${name}.`);
  console.log(`Adres: ${wallet.address}`);
  console.log(`Zaszyfrowany plik: ${wallet.file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    const message = code === "ENOENT" ? "Nie znaleziono portfela. Najpierw użyj create."
      : code === "ABORT_ERR" ? "Przerwano wpisywanie hasła."
      : error instanceof Error ? error.message : "Nie udało się obsłużyć portfela.";
    console.error(`FAILED: ${message}`);
    process.exitCode = 1;
  });
}
