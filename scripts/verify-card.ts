import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";

const GET_CARD_SELECTOR = "0x62bd42db";
const STATUS = ["ACTIVE", "REDEEMED"];

const ref = process.argv[2];
if (!ref) {
  console.error("Użycie: npm run -s verify-card -- <etykieta np. A3 | uuid 0x…>");
  process.exit(1);
}

const contract = contractAddress();
const uuid = resolveUuid(ref, contract);
const names = knownNames();
const rpcUrls = [process.env.RPC_URL_1, process.env.RPC_URL_2].filter((url): url is string => !!url);

console.log(`Niezależna weryfikacja karty ${ref} – bezpośredni odczyt z blockchaina (eth_call), bez aplikacji`);
console.log(`  kontrakt: ${contract}`);
console.log(`  uuid:     ${uuid}\n`);

const results: string[] = [];
for (const [i, url] of rpcUrls.entries()) {
  const host = new URL(url).host;
  console.log(`RPC ${i + 1} (${host})`);
  try {
    const block = BigInt(await rpc(url, "eth_blockNumber", []));
    const data = GET_CARD_SELECTOR + uuid.slice(2);
    console.log(`  zapytanie: eth_call { to: ${contract}, data: ${data.slice(0, 18)}… } w bloku ${block}`);
    const raw = await rpc(url, "eth_call", [{ to: contract, data }, `0x${block.toString(16)}`]);

    const word = (n: number) => raw.slice(2 + n * 64, 2 + (n + 1) * 64);
    const owner = `0x${word(1).slice(24)}`;
    const status = STATUS[Number(BigInt(`0x${word(2)}`))] ?? `nieznany (${word(2)})`;
    const value = BigInt(`0x${word(3)}`);
    const ownerName = names.get(owner.toLowerCase());

    console.log(`  właściciel: ${ownerName ? `${ownerName} ` : ""}(${owner})`);
    console.log(`  status:     ${status}`);
    console.log(`  wartość:    ${value} PLN\n`);
    results.push(`${owner.toLowerCase()} ${status}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const notFound = /revert/i.test(message);
    console.log(`  ${notFound ? "karta nie istnieje (kontrakt odrzucił getCard)" : `RPC niedostępne: ${message}`}\n`);
    results.push(notFound ? "brak karty" : "");
  }
}

const answered = results.filter(Boolean);
if (answered.length === 0) {
  console.log("WYNIK: żadne RPC nie odpowiedziało");
  process.exit(1);
}
if (new Set(answered).size === 1) {
  console.log(`WYNIK: ZGODNE – ${answered.length === 1 ? "jedno źródło odpowiedziało" : "oba źródła wskazują ten sam stan"}`);
} else {
  console.log("WYNIK: NIEZGODNE – źródła wskazują różny stan");
  process.exit(1);
}

async function rpc(url: string, method: string, params: unknown[]): Promise<string> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await response.json()) as { result?: string; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return body.result!;
}

function contractAddress(): string {
  if (process.env.GIFTCARDS_ADDRESS) return process.env.GIFTCARDS_ADDRESS;
  const file = fileURLToPath(new URL("../ignition/deployments/chain-11155111/deployed_addresses.json", import.meta.url));
  if (!existsSync(file)) throw new Error("Brak adresu kontraktu – ustaw GIFTCARDS_ADDRESS w .env");
  return JSON.parse(readFileSync(file, "utf8"))["GiftCardsModule#GiftCards"];
}

function resolveUuid(ref: string, contract: string): string {
  if (/^0x[0-9a-fA-F]{64}$/.test(ref)) return ref;
  const file = fileURLToPath(new URL("../labels.json", import.meta.url));
  const labels = existsSync(file) ? JSON.parse(readFileSync(file, "utf8"))[contract.toLowerCase()] ?? {} : {};
  if (!labels[ref]) {
    console.error(`Nieznana etykieta „${ref}” dla kontraktu ${contract} – podaj pełny uuid 0x…`);
    process.exit(1);
  }
  return labels[ref];
}

function knownNames(): Map<string, string> {
  const map = new Map<string, string>();
  for (const user of ["alice", "bob", "charlie"]) {
    const file = fileURLToPath(new URL(`../wallets/${user}.key`, import.meta.url));
    if (!existsSync(file)) continue;
    const key = readFileSync(file, "utf8").trim() as `0x${string}`;
    map.set(privateKeyToAccount(key).address.toLowerCase(), user);
  }
  return map;
}
