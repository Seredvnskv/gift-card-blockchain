import assert from "node:assert/strict";
import { expect } from "chai";
import { network } from "hardhat";
import type { GiftCards } from "../types/ethers-contracts/GiftCards.js";

const connection = await network.create("hardhatMainnet");
const { ethers } = connection;
const [issuer, alice, bob, charlie] = await ethers.getSigners();
const uuid = ethers.id("A1");
const ACTIVE = 0n;
const REDEEMED = 1n;

describe("GiftCards", function () {
  let cards: GiftCards;

  beforeEach(async function () {
    cards = await ethers.deployContract("GiftCards", issuer);
    await cards.waitForDeployment();
  });

  after(async function () {
    await connection.close();
  });

  it("creates a unique ACTIVE card for the recipient (R1, R2)", async function () {
    await expect(cards.issue(uuid, alice.address, 250n))
      .to.emit(cards, "Issued")
      .withArgs(uuid, issuer.address, alice.address, 250n);
    expect(await cards.getCard(uuid)).to.deep.equal([uuid, alice.address, ACTIVE, 250n]);

    await expect(cards.connect(charlie).issue(uuid, charlie.address, 999n))
      .to.be.revertedWithCustomError(cards, "CardAlreadyExists").withArgs(uuid);
    expect(await cards.getCard(uuid)).to.deep.equal([uuid, alice.address, ACTIVE, 250n]);
  });

  it("keeps cards with different identifiers independent", async function () {
    const otherUuid = ethers.id("A2");
    await cards.issue(uuid, alice.address, 100n);
    await cards.issue(otherUuid, alice.address, 50n);
    await cards.connect(alice).transfer(uuid, bob.address);
    expect((await cards.getCard(otherUuid)).owner).to.equal(alice.address);
    expect((await cards.getCard(otherUuid)).status).to.equal(ACTIVE);
    expect((await cards.getCard(otherUuid)).value).to.equal(50n);
    expect((await cards.getCard(uuid)).value).to.equal(100n);
  });

  it("transfers ownership and revokes the previous owner's authority (R3, R4)", async function () {
    await cards.issue(uuid, alice.address, 100n);
    await expect(cards.connect(alice).transfer(uuid, bob.address))
      .to.emit(cards, "Transferred").withArgs(uuid, alice.address, bob.address);
    expect(await cards.getCard(uuid)).to.deep.equal([uuid, bob.address, ACTIVE, 100n]);
    await expect(cards.connect(alice).transfer(uuid, charlie.address))
      .to.be.revertedWithCustomError(cards, "NotCardOwner").withArgs(alice.address, bob.address);
    expect((await cards.getCard(uuid)).owner).to.equal(bob.address);
  });

  it("rejects transfer and redemption by a different user without changing state (R4, R7)", async function () {
    await cards.issue(uuid, alice.address, 100n);
    const before = await cards.getCard(uuid);
    await expect(cards.connect(charlie).transfer(uuid, charlie.address))
      .to.be.revertedWithCustomError(cards, "NotCardOwner").withArgs(charlie.address, alice.address);
    await expect(cards.connect(charlie).redeem(uuid))
      .to.be.revertedWithCustomError(cards, "NotCardOwner").withArgs(charlie.address, alice.address);
    expect(await cards.getCard(uuid)).to.deep.equal(before);
    expect(await cards.queryFilter(cards.filters.Transferred(uuid))).to.have.length(0);
    expect(await cards.queryFilter(cards.filters.Redeemed(uuid))).to.have.length(0);
  });

  it("redeems once, preserves the owner and blocks subsequent transfer and redemption (R5, R6)", async function () {
    await cards.issue(uuid, alice.address, 100n);
    await cards.connect(alice).transfer(uuid, bob.address);
    await expect(cards.connect(bob).redeem(uuid))
      .to.emit(cards, "Redeemed").withArgs(uuid, bob.address);
    const redeemed = [uuid, bob.address, REDEEMED, 100n];
    expect(await cards.getCard(uuid)).to.deep.equal(redeemed);

    await expect(cards.connect(bob).redeem(uuid))
      .to.be.revertedWithCustomError(cards, "CardAlreadyRedeemed").withArgs(uuid);
    expect(await cards.getCard(uuid)).to.deep.equal(redeemed);
    await expect(cards.connect(bob).transfer(uuid, charlie.address))
      .to.be.revertedWithCustomError(cards, "CardAlreadyRedeemed").withArgs(uuid);
    expect(await cards.getCard(uuid)).to.deep.equal(redeemed);
    await expect(cards.issue(uuid, alice.address, 100n))
      .to.be.revertedWithCustomError(cards, "CardAlreadyExists").withArgs(uuid);
    expect(await cards.getCard(uuid)).to.deep.equal(redeemed);
    expect(await cards.queryFilter(cards.filters.Redeemed(uuid))).to.have.length(1);
  });

  it("rejects nonexistent cards on read, transfer and redemption", async function () {
    await expect(cards.getCard(uuid))
      .to.be.revertedWithCustomError(cards, "CardNotFound").withArgs(uuid);
    await expect(cards.connect(alice).transfer(uuid, bob.address))
      .to.be.revertedWithCustomError(cards, "CardNotFound").withArgs(uuid);
    await expect(cards.connect(alice).redeem(uuid))
      .to.be.revertedWithCustomError(cards, "CardNotFound").withArgs(uuid);
  });

  it("rejects an empty identifier and zero recipients without changing state", async function () {
    await expect(cards.issue(uuid, alice.address, 0n))
      .to.be.revertedWithCustomError(cards, "InvalidValue");
    await expect(cards.issue(ethers.ZeroHash, alice.address, 100n))
      .to.be.revertedWithCustomError(cards, "InvalidUuid");
    await expect(cards.issue(uuid, ethers.ZeroAddress, 100n))
      .to.be.revertedWithCustomError(cards, "InvalidRecipient");
    await expect(cards.getCard(uuid))
      .to.be.revertedWithCustomError(cards, "CardNotFound");
    await cards.issue(uuid, alice.address, 100n);
    await expect(cards.connect(alice).transfer(uuid, ethers.ZeroAddress))
      .to.be.revertedWithCustomError(cards, "InvalidRecipient");
    expect(await cards.getCard(uuid)).to.deep.equal([uuid, alice.address, ACTIVE, 100n]);
  });

  it("provides a complete chronological history with unique operation identifiers (R9)", async function () {
    await cards.issue(uuid, alice.address, 100n);
    await cards.connect(alice).transfer(uuid, bob.address);
    await cards.connect(bob).transfer(uuid, charlie.address);
    await cards.connect(charlie).redeem(uuid);

    const logs = await ethers.provider.getLogs({
      address: await cards.getAddress(),
      topics: [null, uuid],
      fromBlock: (await cards.deploymentTransaction()!.wait())!.blockNumber,
      toBlock: "latest",
    });
    const history = logs.map((log) => cards.interface.parseLog(log)!);
    expect(history.map((event) => event.name))
      .to.deep.equal(["Issued", "Transferred", "Transferred", "Redeemed"]);
    expect(history.map((event) => [...event.args])).to.deep.equal([
      [uuid, issuer.address, alice.address, 100n],
      [uuid, alice.address, bob.address],
      [uuid, bob.address, charlie.address],
      [uuid, charlie.address],
    ]);
    expect(new Set(logs.map((log) => `${log.transactionHash}:${log.index}`)).size).to.equal(4);
    expect(await cards.getCard(uuid)).to.deep.equal([uuid, charlie.address, REDEEMED, 100n]);
  });

  async function prepareSignedTransfers() {
    // A real local key allows retaining the exact signed bytes for replay tests.
    const wallet = ethers.Wallet.createRandom().connect(ethers.provider);
    await (await issuer.sendTransaction({ to: wallet.address, value: ethers.parseEther("1") })).wait();
    await cards.issue(uuid, wallet.address, 100n);
    const transaction = {
      to: await cards.getAddress(),
      nonce: 0,
      chainId: (await ethers.provider.getNetwork()).chainId,
      gasLimit: 150_000n,
      gasPrice: ethers.parseUnits("10", "gwei"),
      type: 0,
    };
    const rawBob = await wallet.signTransaction({
      ...transaction, data: cards.interface.encodeFunctionData("transfer", [uuid, bob.address]),
    });
    const rawCharlie = await wallet.signTransaction({
      ...transaction, data: cards.interface.encodeFunctionData("transfer", [uuid, charlie.address]),
    });
    return { wallet, rawBob, rawCharlie };
  }

  it("verifies a real owner's signature and rejects replay of the exact signed bytes (R7, R8)", async function () {
    const { wallet, rawBob } = await prepareSignedTransfers();
    expect(ethers.Transaction.from(rawBob).from).to.equal(wallet.address);
    const transaction = await ethers.provider.broadcastTransaction(rawBob);
    expect((await transaction.wait())!.status).to.equal(1);

    await assert.rejects(
      ethers.provider.send("eth_sendRawTransaction", [rawBob]),
      /nonce|known|already|imported/i,
    );
    expect(await cards.getCard(uuid)).to.deep.equal([uuid, bob.address, ACTIVE, 100n]);
    expect(await cards.queryFilter(cards.filters.Transferred(uuid))).to.have.length(1);

    // Returning ownership does not make the old authorization reusable.
    await cards.connect(bob).transfer(uuid, wallet.address);
    await assert.rejects(
      ethers.provider.send("eth_sendRawTransaction", [rawBob]),
      /nonce|known|already|imported/i,
    );
    expect((await cards.getCard(uuid)).owner).to.equal(wallet.address);
    expect(await cards.queryFilter(cards.filters.Transferred(uuid))).to.have.length(2);
  });

  it("commits exactly one of two signed transfers from the same initial state (R13, local)", async function () {
    const { wallet, rawBob, rawCharlie } = await prepareSignedTransfers();
    // Both operations are valid before either is submitted.
    await cards.connect(wallet).transfer.staticCall(uuid, bob.address);
    await cards.connect(wallet).transfer.staticCall(uuid, charlie.address);
    for (const raw of [rawBob, rawCharlie]) {
      const signed = ethers.Transaction.from(raw);
      expect(signed.from).to.equal(wallet.address);
      expect(signed.nonce).to.equal(0);
    }

    await ethers.provider.send("evm_setAutomine", [false]);
    try {
      const results = await Promise.allSettled([rawBob, rawCharlie].map(
        (raw) => ethers.provider.send("eth_sendRawTransaction", [raw]),
      ));
      expect(results.some((result) => result.status === "fulfilled")).to.equal(true);
      await ethers.provider.send("evm_mine", []);
    } finally {
      await ethers.provider.send("evm_setAutomine", [true]);
    }

    const receipts = await Promise.all([rawBob, rawCharlie].map(
      (raw) => ethers.provider.getTransactionReceipt(ethers.keccak256(raw)),
    ));
    expect(receipts.filter((receipt) => receipt?.status === 1)).to.have.length(1);
    const card = await cards.getCard(uuid);
    expect([bob.address, charlie.address]).to.include(card.owner);
    expect(card.status).to.equal(ACTIVE);
    const transfers = await cards.queryFilter(cards.filters.Transferred(uuid));
    expect(transfers).to.have.length(1);
    expect(transfers[0].args.to).to.equal(card.owner);
  });
});
