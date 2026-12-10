import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { type Address, encodeFunctionData, keccak256, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { broadcast, checkPair, findWinner } from "../src/conflict.ts";
import type { SignedOp } from "../src/signed.ts";

describe("T13/R13: konfliktujące operacje z tym samym nonce", async () => {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const [issuer, bob, charlie] = await viem.getWalletClients();
  const chainId = await publicClient.getChainId();

  async function fixture() {
    const cards = await viem.deployContract("GiftCards");
    const alice = privateKeyToAccount(generatePrivateKey());
    await issuer.sendTransaction({ to: alice.address, value: 10n ** 18n });
    const uuid = keccak256(toHex("A5"));
    await cards.write.issue([uuid, alice.address, 100n]);

    async function sign(recipient: Address, nonce = 0, signer = alice, card = uuid): Promise<SignedOp> {
      const raw = await signer.signTransaction({
        type: "eip1559", chainId, to: cards.address, nonce, gas: 100_000n,
        maxFeePerGas: 100_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n,
        data: encodeFunctionData({ abi: cards.abi, functionName: "transfer", args: [card, recipient] }),
      });
      return {
        opis: "test", uuid: card, podpisujacy: signer.address, kontrakt: cards.address,
        nonce, chainId, hash: keccak256(raw), podpisanaTransakcja: raw,
      };
    }
    return { cards, alice, uuid, sign };
  }

  it("akceptuje tylko dwie różne operacje jednego konta z tym samym nonce", async () => {
    const { alice, uuid, sign } = await fixture();
    const t1 = await sign(bob.account.address);
    const t2 = await sign(charlie.account.address);
    assert.deepEqual(await checkPair([t1, t2]), { signer: alice.address, nonce: 0, uuid });
    await assert.rejects(checkPair([t1, await sign(charlie.account.address, 0, alice, keccak256(toHex("A6")))]), /tej samej karty/);
    await assert.rejects(checkPair([t1, t1]), /ta sama operacja/);
    await assert.rejects(checkPair([t1, await sign(charlie.account.address, 1)]), /różne nonce/);
    const other = privateKeyToAccount(generatePrivateKey());
    await assert.rejects(checkPair([t1, await sign(charlie.account.address, 0, other)]), /ten sam portfel/);
  });

  it("do stanu kanonicznego trafia dokładnie jedna operacja, druga jest nieważna", async () => {
    const { cards, uuid, sign } = await fixture();
    const ops = [await sign(bob.account.address), await sign(charlie.account.address)] as const;
    const { signer, nonce } = await checkPair(ops);

    const sent = await broadcast([publicClient, publicClient], ops);
    assert.equal(sent.filter((r) => r.status === "fulfilled").length, 1, "sieć przyjmuje tylko jedną z nich");

    const result = await findWinner([publicClient, publicClient], ops, signer, nonce);
    assert.ok(result);
    assert.equal(result.receipt.status, "success");
    await assert.rejects(publicClient.getTransactionReceipt({ hash: ops[result.loser].hash }));
    const expected = result.winner === 0 ? bob.account.address : charlie.account.address;
    assert.equal((await cards.read.getCard([uuid])).owner.toLowerCase(), expected.toLowerCase());
  });
});
