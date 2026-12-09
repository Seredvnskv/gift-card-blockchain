import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, it } from "mocha";
import { network } from "hardhat";
import { ZeroAddress } from "ethers";
import { parseAmount, uuidToBytes16 } from "../scripts/input.ts";

describe("GiftCards - local R1-R6", function () {
  async function setup() {
    const connection = await network.connect();
    const [alice, bob, charlie] = await connection.ethers.getSigners();
    const card = await connection.ethers.deployContract("GiftCards");
    await card.waitForDeployment();
    const id = uuidToBytes16(randomUUID());
    return { card, alice, bob, charlie, id };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;
  async function state(s: Setup, owner: string, status = 0n) {
    const value = await s.card.getGiftCard(s.id);
    assert.equal(value.owner, owner);
    assert.equal(value.amountPln, 100n);
    assert.equal(value.status, status);
  }
  async function mined(tx: Promise<{ wait(): Promise<unknown> }>) {
    await (await tx).wait();
  }
  describe("Acceptance T1-T6: one UUID, sequential state", function () {
    let s: Setup;
    before(async () => { s = await setup(); });
    it("T1 issues 100 PLN to Alice", async () => {
      await mined(s.card.issue(s.id, s.alice.address, 100n));
      await state(s, s.alice.address);
    });
    it("T2 reads Alice by the same UUID", async () => { await state(s, s.alice.address); });
    it("T3 Alice transfers to Bob", async () => {
      await mined(s.card.connect(s.alice).getFunction("transfer")(s.id, s.bob.address));
      await state(s, s.bob.address);
    });
    it("T4 rejects Charlie, preserving Bob and 100 PLN", async () => {
      await assert.rejects(s.card.connect(s.charlie).getFunction("transfer")(s.id, s.charlie.address), /Not owner/);
      await state(s, s.bob.address);
    });
    it("T5 Bob redeems, preserving owner and amount", async () => {
      await mined(s.card.connect(s.bob).getFunction("redeem")(s.id));
      await state(s, s.bob.address, 1n);
    });
    it("T6 rejects second redeem", async () => {
      await assert.rejects(s.card.connect(s.bob).getFunction("redeem")(s.id), /Card already redeemed/);
      await state(s, s.bob.address, 1n);
    });
    it("T6 rejects transfer after redeem", async () => {
      await assert.rejects(s.card.connect(s.bob).getFunction("transfer")(s.id, s.charlie.address), /Card already redeemed/);
      await state(s, s.bob.address, 1n);
    });
  });
  it("rejects duplicate UUID, zero recipient and unauthorized redeem without mutation", async () => {
    const s = await setup();
    await mined(s.card.issue(s.id, s.alice.address, 100n));
    for (const [operation, reason] of [
      [() => s.card.issue(s.id, s.bob.address, 250n), /UUID already exists/],
      [() => s.card.transfer(s.id, ZeroAddress), /Zero recipient/],
      [() => s.card.connect(s.charlie).getFunction("redeem")(s.id), /Not owner/],
    ] as const) {
      await assert.rejects(operation(), reason);
      await state(s, s.alice.address);
    }
  });
  it("rejects missing cards for every operation", async () => {
    const s = await setup();
    for (const operation of [
      () => s.card.getGiftCard(s.id),
      () => s.card.transfer(s.id, s.bob.address),
      () => s.card.redeem(s.id),
    ]) {
      await assert.rejects(operation(), /Card not found/);
      await assert.rejects(s.card.getGiftCard(s.id), /Card not found/);
    }
  });
  it("rejects zero UUID, zero owner and zero amount; failed issues create no card", async () => {
    const s = await setup();
    const zero = `0x${"0".repeat(32)}`;
    for (const [id, owner, amount, reason] of [
      [zero, s.alice.address, 100n, /Zero UUID/],
      [s.id, ZeroAddress, 100n, /Zero owner/],
      [s.id, s.alice.address, 0n, /Zero amount/],
    ] as const) {
      await assert.rejects(s.card.issue(id, owner, amount), reason);
      await assert.rejects(s.card.getGiftCard(id), /Card not found/);
    }
  });
  it("allows Charlie to issue to Alice without an issuer role", async () => {
    const s = await setup();
    await mined(s.card.connect(s.charlie).getFunction("issue")(s.id, s.alice.address, 100n));
    await state(s, s.alice.address);
  });
});

describe("CLI input", function () {
  for (const value of ["1", "50", "100", "250", ((1n << 256n) - 1n).toString()]) {
    it(`accepts ${value} PLN exactly`, () => assert.equal(parseAmount(value), BigInt(value)));
  }
  for (const value of ["0", "-1", "100.50", "100,50", "100.00", "100,00", "0.01", "1e2", (1n << 256n).toString(), "abc", "", " 100", "+1", "１２", "1 00", "100\n"]) {
    it(`rejects amount ${JSON.stringify(value)}`, () => assert.throws(() => parseAmount(value)));
  }
  it("requires a complete nonzero UUID", () => {
    const uuid = randomUUID();
    assert.equal(uuidToBytes16(uuid), `0x${uuid.replaceAll("-", "")}`);
    for (const invalid of ["A1", uuid.slice(0, 8), "00000000-0000-0000-0000-000000000000", "bad", `${uuid}\n`]) {
      assert.throws(() => uuidToBytes16(invalid));
    }
  });
});
