import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Hex, isHex, toHex } from "viem";
import { giftCardsAddress } from "./chain.ts";

const FILE = fileURLToPath(new URL("../labels.json", import.meta.url));

type LabelsFile = Record<string, Record<string, Hex>>; // adres kontraktu → { etykieta → uuid }

function load(): LabelsFile {
  return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
}

export function allLabels(): Record<string, Hex> {
  return load()[giftCardsAddress().toLowerCase()] ?? {};
}

export function saveLabel(label: string, uuid: Hex) {
  const data = load();
  const key = giftCardsAddress().toLowerCase();
  data[key] = { ...data[key], [label]: uuid };
  writeFileSync(FILE, JSON.stringify(data, null, 2) + "\n");
}

export function newUuid(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

export function resolveCard(ref: string): Hex {
  if (isHex(ref) && ref.length === 66) return ref;
  const uuid = allLabels()[ref];
  if (!uuid) throw new Error(`Nieznana karta „${ref}” – podaj etykietę z \`list\` albo pełny uuid 0x…`);
  return uuid;
}

export function labelOf(uuid: Hex): string | undefined {
  return Object.entries(allLabels()).find(([, u]) => u.toLowerCase() === uuid.toLowerCase())?.[0];
}
