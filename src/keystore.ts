import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Hex, bytesToHex, hexToBytes, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const KEYSTORE_DIR = join(homedir(), ".giftcards-wallet");

export type Keystore = {
  version: 3;
  id: string;
  address: string; // publiczny adres bez 0x (jawny, jak w geth)
  crypto: {
    cipher: "aes-128-ctr";
    cipherparams: { iv: string };
    ciphertext: string;
    kdf: "scrypt";
    kdfparams: { dklen: number; salt: string; n: number; r: number; p: number };
    mac: string;
  };
};

const SCRYPT = { n: 2 ** 17, r: 8, p: 1, dklen: 32 };

export function keystorePath(user: string): string {
  return join(KEYSTORE_DIR, `${user}.json`);
}

export function hasKeystore(user: string): boolean {
  return existsSync(keystorePath(user));
}

export function loadKeystore(user: string): Keystore {
  const file = keystorePath(user);
  if (!existsSync(file)) throw new Error(`Brak portfela ${file} – utwórz go: wallet create ${user}`);
  return JSON.parse(readFileSync(file, "utf8"));
}

export function saveKeystore(user: string, keystore: Keystore): string {
  const file = keystorePath(user);
  if (existsSync(file)) throw new Error(`Portfel ${file} już istnieje – nie nadpisuję`);
  mkdirSync(KEYSTORE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(keystore, null, 2) + "\n", { mode: 0o600 });
  return file;
}

export async function encryptKey(privateKey: Hex, password: string): Promise<Keystore> {
  if (password.length === 0) throw new Error("Hasło nie może być puste");
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const derived = await deriveKey(password, salt, SCRYPT);
  const cipher = createCipheriv("aes-128-ctr", derived.subarray(0, 16), iv);
  const ciphertext = Buffer.concat([cipher.update(hexToBytes(privateKey)), cipher.final()]);
  return {
    version: 3,
    id: randomUUID(),
    address: privateKeyToAccount(privateKey).address.slice(2).toLowerCase(),
    crypto: {
      cipher: "aes-128-ctr",
      cipherparams: { iv: iv.toString("hex") },
      ciphertext: ciphertext.toString("hex"),
      kdf: "scrypt",
      kdfparams: { dklen: SCRYPT.dklen, salt: salt.toString("hex"), n: SCRYPT.n, r: SCRYPT.r, p: SCRYPT.p },
      mac: mac(derived, ciphertext),
    },
  };
}

export async function decryptKey(keystore: Keystore, password: string): Promise<Hex> {
  const { crypto } = keystore;
  if (crypto.kdf !== "scrypt" || crypto.cipher !== "aes-128-ctr") throw new Error("Nieobsługiwany format portfela");
  const { salt, n, r, p, dklen } = crypto.kdfparams;
  const derived = await deriveKey(password, Buffer.from(salt, "hex"), { n, r, p, dklen });
  const ciphertext = Buffer.from(crypto.ciphertext, "hex");
  const expected = Buffer.from(crypto.mac, "hex");
  const actual = Buffer.from(mac(derived, ciphertext), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error("Nieprawidłowe hasło");

  const decipher = createDecipheriv("aes-128-ctr", derived.subarray(0, 16), Buffer.from(crypto.cipherparams.iv, "hex"));
  const key = bytesToHex(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
  if (privateKeyToAccount(key).address.slice(2).toLowerCase() !== keystore.address.toLowerCase())
    throw new Error("Portfel uszkodzony – adres nie zgadza się z kluczem");
  return key;
}

function deriveKey(password: string, salt: Buffer, params: { n: number; r: number; p: number; dklen: number }) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password.normalize("NFKC"),
      salt,
      params.dklen,
      { N: params.n, r: params.r, p: params.p, maxmem: 256 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}

function mac(derived: Buffer, ciphertext: Buffer): string {
  return keccak256(Buffer.concat([derived.subarray(16, 32), ciphertext])).slice(2);
}
