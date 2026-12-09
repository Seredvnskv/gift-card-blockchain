import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decryptKey, encryptKey } from "../src/keystore.ts";

describe("Keystore (R7)", () => {
  it("klucz zaszyfrowany hasłem odszyfrowuje się tylko tym hasłem", async () => {
    const key = generatePrivateKey();
    const keystore = await encryptKey(key, "haslo-alice");

    assert.equal(`0x${keystore.address}`, privateKeyToAccount(key).address.toLowerCase());
    assert.ok(!JSON.stringify(keystore).includes(key.slice(2)), "klucz nie może być zapisany jawnie");
    assert.equal(await decryptKey(keystore, "haslo-alice"), key);
    await assert.rejects(decryptKey(keystore, "zle-haslo"), /Nieprawidłowe hasło/);
  });

  it("odrzuca puste hasło", async () => {
    await assert.rejects(encryptKey(generatePrivateKey(), ""), /nie może być puste/);
  });
});
