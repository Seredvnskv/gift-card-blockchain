import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { expect } from "chai";
import { createWallet, walletPath } from "../scripts/wallet.js";
import { ensureDemoWallets } from "../scripts/setup-wallets.js";

describe("Demo wallet preparation", function () {
  this.timeout(30_000);
  let directory: string;

  beforeEach(async function () {
    directory = await mkdtemp(join(tmpdir(), "gift-card-setup-test-"));
  });
  afterEach(async function () {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("gift-card-setup-test-"));
    await rm(directory, { recursive: true, force: true });
  });

  it("creates only missing wallets and reuses them without asking for passwords", async function () {
    const alice = await createWallet("alice", "alice-test-password", directory);
    const original = await readFile(alice.file, "utf8");
    let prompts = 0;
    const first = await ensureDemoWallets(directory, async () => {
      prompts++;
      return "test-password";
    }, () => {});
    expect(prompts).to.equal(2); // One visible password prompt for each missing wallet.
    expect(first.alice).to.equal(alice.address);
    expect(new Set(Object.values(first)).size).to.equal(3);
    const second = await ensureDemoWallets(directory, async () => {
      throw new Error("An existing wallet must not request a password.");
    }, () => {});
    expect(second).to.deep.equal(first);
    expect(await readFile(alice.file, "utf8")).to.equal(original);
  });

  it("does not replace a damaged wallet", async function () {
    await writeFile(walletPath("alice", directory), "damaged-wallet");
    await assert.rejects(ensureDemoWallets(directory, async () => {
      throw new Error("Must not ask for a new wallet password.");
    }, () => {}), SyntaxError);
    expect(await readFile(walletPath("alice", directory), "utf8")).to.equal("damaged-wallet");
  });
});
