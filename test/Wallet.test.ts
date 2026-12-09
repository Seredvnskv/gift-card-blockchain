import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { expect } from "chai";
import { Wallet } from "ethers";
import { createWallet, walletAddress, walletPath } from "../scripts/wallet.js";

describe("Local encrypted wallets", function () {
  this.timeout(30_000);
  let directory: string;

  beforeEach(async function () {
    directory = await mkdtemp(join(tmpdir(), "gift-card-wallet-test-"));
  });

  afterEach(async function () {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("gift-card-wallet-test-"));
    await rm(directory, { recursive: true, force: true });
  });

  it("stores an encrypted key, reads its address and unlocks only with the correct password", async function () {
    const result = await createWallet("alice", "test-password", directory);
    const json = await readFile(result.file, "utf8");
    const unlocked = await Wallet.fromEncryptedJson(json, "test-password");
    expect(unlocked.address).to.equal(result.address);
    expect(await walletAddress("alice", directory)).to.equal(result.address);
    expect(json).not.to.include(unlocked.privateKey.slice(2));
    await assert.rejects(Wallet.fromEncryptedJson(json, "wrong-password"));
  });

  it("refuses to overwrite an existing wallet", async function () {
    const first = await createWallet("bob", "first-password", directory);
    const before = await readFile(first.file, "utf8");
    await assert.rejects(createWallet("bob", "other-password", directory), /nie został nadpisany/);
    expect(await readFile(first.file, "utf8")).to.equal(before);
    expect(await walletAddress("bob", directory)).to.equal(first.address);
  });

  it("rejects unsafe names and empty passwords", async function () {
    expect(() => walletPath("../alice", directory)).to.throw("Nazwa");
    await assert.rejects(createWallet("charlie", "", directory), /puste/);
  });
});
