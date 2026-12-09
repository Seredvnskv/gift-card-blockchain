import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { getAddress, keccak256, toHex } from "viem";

const ACTIVE = 0;
const REDEEMED = 1;
const uuid = (label: string) => keccak256(toHex(label));

describe("GiftCards", async () => {
  const { viem } = await network.create();
  const [alice, bob, charlie] = await viem.getWalletClients();

  async function deploy() {
    const cards = await viem.deployContract("GiftCards");
    const as = (wallet: typeof alice) =>
      viem.getContractAt("GiftCards", cards.address, { client: { wallet } });
    return { cards, asAlice: await as(alice), asBob: await as(bob), asCharlie: await as(charlie) };
  }

  it("R1/R2: issue tworzy ACTIVE aktywo przypisane do odbiorcy", async () => {
    const { cards } = await deploy();
    const id = uuid("A1");
    await viem.assertions.emitWithArgs(
      cards.write.issue([id, alice.account.address, 100n]),
      cards,
      "Issued",
      [id, getAddress(alice.account.address), getAddress(alice.account.address), 100n],
    );
    const card = await cards.read.getCard([id]);
    assert.equal(card.owner, getAddress(alice.account.address));
    assert.equal(card.status, ACTIVE);
  });

  it("R1: nie da się wydać dwa razy tego samego uuid", async () => {
    const { cards } = await deploy();
    const id = uuid("A1");
    await cards.write.issue([id, alice.account.address, 100n]);
    await viem.assertions.revertWithCustomError(
      cards.write.issue([id, bob.account.address, 100n]),
      cards,
      "CardAlreadyExists",
    );
  });

  it("R3/R4: transfer tylko przez właściciela", async () => {
    const { cards, asAlice, asCharlie } = await deploy();
    const id = uuid("A1");
    await cards.write.issue([id, alice.account.address, 100n]);

    await asAlice.write.transfer([id, bob.account.address]);
    assert.equal((await cards.read.getCard([id])).owner, getAddress(bob.account.address));

    await viem.assertions.revertWithCustomError(
      asCharlie.write.transfer([id, charlie.account.address]),
      cards,
      "NotCardOwner",
    );
    const card = await cards.read.getCard([id]);
    assert.equal(card.owner, getAddress(bob.account.address));
    assert.equal(card.status, ACTIVE);
  });

  it("R5/R6: redeem zmienia status, ponowny redeem i transfer są odrzucane", async () => {
    const { cards, asAlice, asBob } = await deploy();
    const id = uuid("A1");
    await cards.write.issue([id, alice.account.address, 100n]);
    await asAlice.write.transfer([id, bob.account.address]);

    await asBob.write.redeem([id]);
    let card = await cards.read.getCard([id]);
    assert.equal(card.owner, getAddress(bob.account.address));
    assert.equal(card.status, REDEEMED);

    await viem.assertions.revertWithCustomError(asBob.write.redeem([id]), cards, "CardAlreadyRedeemed");
    await viem.assertions.revertWithCustomError(
      asBob.write.transfer([id, charlie.account.address]),
      cards,
      "CardAlreadyRedeemed",
    );
    card = await cards.read.getCard([id]);
    assert.equal(card.owner, getAddress(bob.account.address));
    assert.equal(card.status, REDEEMED);
  });
});
