/**
 * T10 / R10 – weryfikacja stanu karty bez aplikacji: jedno surowe zapytanie JSON-RPC `eth_call`
 * (getCard) do RPC 2 (inny dostawca niż główne RPC aplikacji), bez importów z src/.
 * Stan pochodzi wyłącznie z blockchaina. Porównanie dwóch źródeł (T11) robi `compare` w CLI.
 *
 *   npm run -s verify-card -- A3
 *   npm run -s verify-card -- 0x<uuid>
 */
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GET_CARD_SELECTOR = "0x62bd42db"; // pierwsze 4 bajty keccak256("getCard(bytes32)")
const STATUS = ["ACTIVE", "REDEEMED"]; // enum Status { ACTIVE, REDEEMED } w GiftCards.sol

const ref = process.argv[2];
if (!ref || process.argv.length > 3) {
  console.error("Użycie: npm run -s verify-card -- <etykieta np. A3 | uuid 0x…>");
  process.exit(1);
}

const contract = contractAddress();
const uuid = resolveUuid(ref, contract);
const names = knownNames();
const url = process.env.RPC_URL_2 ?? process.env.RPC_URL_1;
if (!url) throw new Error("Brak RPC_URL_2 / RPC_URL_1 w .env");

console.log(`Niezależna weryfikacja (T10) – karta ${ref} odczytana z blockchaina jednym zapytaniem, bez aplikacji`);
console.log(`  kontrakt: ${contract}`);
console.log(`  uuid:     ${uuid}
`);

const result = await readCard(process.env.RPC_URL_2 ? "RPC 2" : "RPC 1", url);
process.exit(result === null ? 1 : 0);

/**
 * Odczyt stanu karty z jednego RPC i wypisanie go. Zwraca opis stanu do porównania
 * („<owner> <status>” albo „brak karty”) lub null, gdy RPC nie odpowiedziało.
 */
async function readCard(name: string, url: string): Promise<string | null> {
  console.log(`${name} (${new URL(url).host})`);
  try {
    const block = BigInt(await rpc(url, "eth_blockNumber", []));
    const data = GET_CARD_SELECTOR + uuid.slice(2);
    console.log(`  zapytanie: eth_call { to: ${contract}, data: ${data.slice(0, 18)}… } w bloku ${block}`);
    const raw = await rpc(url, "eth_call", [{ to: contract, data }, `0x${block.toString(16)}`]);

    // Odpowiedź: 4 słowa po 32 bajty – uuid, owner, status, value.
    const word = (n: number) => raw.slice(2 + n * 64, 2 + (n + 1) * 64);
    const owner = `0x${word(1).slice(24)}`;
    const status = STATUS[Number(BigInt(`0x${word(2)}`))] ?? `nieznany (${word(2)})`;
    const value = BigInt(`0x${word(3)}`);
    const ownerName = names.get(owner.toLowerCase());

    console.log(`  właściciel: ${ownerName ? `${ownerName} ` : ""}(${owner})`);
    console.log(`  status:     ${status}`);
    console.log(`  wartość:    ${value} PLN\n`);
    return `${owner.toLowerCase()} ${status}`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/revert/i.test(message)) {
      console.log("  karta nie istnieje (kontrakt odrzucił getCard)\n");
      return "brak karty";
    }
    console.log(`  RPC niedostępne: ${message}\n`);
    return null;
  }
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

/** Adres → alice/bob/charlie z users.json (tylko publiczne adresy, do czytelnego opisu). */
function knownNames(): Map<string, string> {
  const file = fileURLToPath(new URL("../users.json", import.meta.url));
  const users: Record<string, string> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  return new Map(Object.entries(users).map(([user, address]) => [address.toLowerCase(), user]));
}
