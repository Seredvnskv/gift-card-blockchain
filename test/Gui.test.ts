import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { expect } from "chai";
import { Contract, ContractFactory, JsonRpcProvider, recoverAddress, Transaction, Wallet, id, parseEther } from "ethers";
import { network } from "hardhat";
import { createGuiServer, loadGuiWallets, rpcError } from "../scripts/gui.js";
import { ContractsStore } from "../scripts/contracts-store.js";

describe("GUI integration", function () {
  this.timeout(30_000);

  async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), "gift-card-contract-history-test-"));
    const store = new ContractsStore(join(directory, "contracts.json"));
    const connection = await network.create({ network: "hardhatMainnet", override: { throwOnTransactionFailures: false } });
    const artifact = JSON.parse(await readFile("artifacts/contracts/GiftCards.sol/GiftCards.json", "utf8"));
    const deployed = await connection.ethers.deployContract("GiftCards");
    await deployed.waitForDeployment();
    const server = createGuiServer({
      mode: "demo", chainId: 31337, contractAddress: await deployed.getAddress(),
      users: [], abi: artifact.abi, bytecode: artifact.bytecode,
    }, async (request) => {
      try {
        return { jsonrpc: "2.0", id: request.id, result: await connection.provider.request({ method: request.method, params: request.params ?? [] }) };
      } catch (error) {
        return { jsonrpc: "2.0", id: request.id, error: rpcError(error) };
      }
    }, { store, sessionId: "test-session" });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const provider = new JsonRpcProvider(`${url}/rpc`, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
    provider.pollingInterval = 10;
    return {
      connection, artifact, deployed, url, provider, store,
      async close() {
        provider.destroy();
        const closed = new Promise<void>((done) => server.close(() => done()));
        server.closeAllConnections();
        await closed; await connection.close();
        assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
        assert.ok(basename(directory).startsWith("gift-card-contract-history-test-"));
        await rm(directory, { recursive: true, force: true });
      },
    };
  }

  it("loads each user's encrypted wallet and reports missing or damaged files", async function () {
    const directory = await mkdtemp(join(tmpdir(), "gift-card-gui-wallet-test-"));
    try {
      const expected = new Map<string, string>();
      for (const name of ["alice", "bob", "charlie"]) {
        const wallet = Wallet.createRandom();
        const data = JSON.parse(await wallet.encrypt("test-password"));
        data.unrelatedField = "must-not-be-sent";
        await writeFile(join(directory, `${name}-wallet.json`), JSON.stringify(data));
        expected.set(name, wallet.address);
      }
      const users = await loadGuiWallets(directory);
      expect(users.map((user) => user.name)).to.deep.equal(["alice", "bob", "charlie"]);
      for (const user of users) {
        expect(user.address).to.equal(expected.get(user.name));
        expect(user.encrypted).not.to.include("must-not-be-sent");
        expect((await Wallet.fromEncryptedJson(user.encrypted!, "test-password")).address).to.equal(user.address);
      }
      await rm(join(directory, "bob-wallet.json"));
      await writeFile(join(directory, "charlie-wallet.json"), "damaged");
      const partiallyLoaded = await loadGuiWallets(directory);
      expect(partiallyLoaded[0].address).to.equal(expected.get("alice"));
      expect(partiallyLoaded[1].error).to.include("Brak wallets/bob-wallet.json");
      expect(partiallyLoaded[2].error).to.include("Nie można wczytać");
      expect(partiallyLoaded.slice(1).every((user) => user.address === null && !user.encrypted)).to.equal(true);
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.ok(basename(directory).startsWith("gift-card-gui-wallet-test-"));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("serves the GUI and ABI while blocking direct access to wallet and environment paths", async function () {
    const app = await fixture();
    try {
      const page = await fetch(app.url);
      expect(page.status).to.equal(200);
      const html = await page.text();
      expect(html).to.include("Stan portfeli");
      expect(html).to.include("Koszt ostatniej operacji");
      expect(html).not.to.include("Scenariusz R1–R6");
      expect(html).not.to.include("Panel demonstracyjny");
      expect(html).not.to.include('id="notice"');
      expect(html).to.include("Wczytaj ostatni z pliku");
      expect(html).to.include("Wyślij cudzym podpisem");
      expect(html).to.include("Wyślij ponownie tę samą transakcję");
      expect((await (await fetch(`${app.url}/api/config`)).json()).contractAddress).to.equal(await app.deployed.getAddress());
      for (const path of ["/.env", "/wallets/alice-wallet.json"]) {
        expect((await fetch(app.url + path)).status).to.equal(404);
      }
      for (const path of ["/app.js", "/styles.css", "/ethers.js"]) {
        expect((await fetch(app.url + path)).status).to.equal(200);
      }
    } finally { await app.close(); }
  });

  it("rejects remote browser origins, unsigned operations and transactions for a different chain", async function () {
    const app = await fixture();
    try {
      const post = (body: unknown, origin?: string) => fetch(`${app.url}/rpc`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body),
      });
      expect((await post({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, "https://example.com")).status).to.equal(403);
      expect((await fetch(`${app.url}/api/contracts`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.com" }, body: "{}",
      })).status).to.equal(403);
      for (const method of ["eth_sendTransaction", "eth_sign", "hardhat_setBalance"]) {
        const result = await (await post({ jsonrpc: "2.0", id: 1, method, params: [] })).json();
        expect(result.error.code).to.equal(-32601);
      }
      const signed = await Wallet.createRandom().signTransaction({ chainId: 1, nonce: 0, to: await app.deployed.getAddress(), gasLimit: 21_000, gasPrice: 1 });
      const result = await (await post({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [signed] })).json();
      expect(result.error.code).to.equal(-32602);
      expect(Transaction.from(signed).chainId).to.equal(1n);
    } finally { await app.close(); }
  });

  it("completes R1–R6 using browser-style signing and the GUI RPC endpoint", async function () {
    const app = await fixture();
    try {
      const [alice, bob, charlie] = Array.from({ length: 3 }, () => Wallet.createRandom().connect(app.provider));
      for (const wallet of [alice, bob, charlie]) {
        await app.connection.provider.request({ method: "hardhat_setBalance", params: [wallet.address, `0x${parseEther("10").toString(16)}`] });
      }
      const deployed = await new ContractFactory(app.artifact.abi, app.artifact.bytecode, alice).deploy();
      await deployed.waitForDeployment();
      const cards = new Contract(await deployed.getAddress(), app.artifact.abi, alice);
      const uuid = id("A1");
      const read = () => cards.getCard(uuid);
      await (await cards.issue(uuid, alice.address, 250)).wait();
      expect([...(await read())]).to.deep.equal([uuid, alice.address, 0n, 250n]);
      await (await cards.transfer(uuid, bob.address)).wait();
      expect([...(await read())]).to.deep.equal([uuid, bob.address, 0n, 250n]);
      const rejected = async (operation: Promise<unknown>, errorName: string) => {
        await assert.rejects(operation, (error: unknown) => {
          const failure = error as { data?: string };
          return !!failure.data && cards.interface.parseError(failure.data)?.name === errorName;
        });
      };
      await rejected(new Contract(await cards.getAddress(), app.artifact.abi, charlie).transfer(uuid, charlie.address), "NotCardOwner");
      expect([...(await read())]).to.deep.equal([uuid, bob.address, 0n, 250n]);
      const bobCards = new Contract(await cards.getAddress(), app.artifact.abi, bob);
      await (await bobCards.redeem(uuid)).wait();
      expect([...(await read())]).to.deep.equal([uuid, bob.address, 1n, 250n]);
      await rejected(bobCards.redeem(uuid), "CardAlreadyRedeemed");
      expect([...(await read())]).to.deep.equal([uuid, bob.address, 1n, 250n]);
      await rejected(bobCards.transfer(uuid, charlie.address), "CardAlreadyRedeemed");
      expect([...(await read())]).to.deep.equal([uuid, bob.address, 1n, 250n]);
    } finally { await app.close(); }
  });

  it("persists confirmed deployments, reloads the last one and preserves history across store instances", async function () {
    const app = await fixture();
    const save = (hash: string) => fetch(`${app.url}/api/contracts`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transactionHash: hash }),
    });
    const latest = async () => (await (await fetch(`${app.url}/api/contracts/latest`)).json()).contract;
    try {
      expect(await latest()).to.equal(null);
      const issue = await app.deployed.issue(id("history-test"), Wallet.createRandom().address, 100n);
      await issue.wait();
      expect((await save(issue.hash)).ok).to.equal(false);
      expect(await latest()).to.equal(null);

      const firstHash = app.deployed.deploymentTransaction()!.hash;
      const results = await Promise.all([save(firstHash), save(firstHash)]);
      expect(results.every((response) => response.status === 201)).to.equal(true);
      const first = await latest();
      expect(first.address).to.equal(await app.deployed.getAddress());
      expect(first.transactionHash).to.equal(firstHash);
      expect(first.blockNumber).to.equal((await app.deployed.deploymentTransaction()!.wait())!.blockNumber);
      expect(JSON.parse(await readFile(app.store.file, "utf8"))).to.have.length(1);

      const second = await app.connection.ethers.deployContract("GiftCards");
      await second.waitForDeployment();
      expect((await save(second.deploymentTransaction()!.hash)).status).to.equal(201);
      expect((await save(firstHash)).status).to.equal(201);
      expect((await latest()).address).to.equal(await second.getAddress());
      const reopened = new ContractsStore(app.store.file);
      expect((await reopened.latest("demo", 31337, "test-session"))!.address).to.equal(await second.getAddress());
      expect(await reopened.latest("demo", 31337, "other-session")).to.equal(null);
      expect(await reopened.latest("sepolia", 11155111)).to.equal(null);
      expect(JSON.parse(await readFile(app.store.file, "utf8"))).to.have.length(2);

      await writeFile(app.store.file, "damaged-history");
      expect((await save(firstHash)).ok).to.equal(false);
      expect(await readFile(app.store.file, "utf8")).to.equal("damaged-history");
    } finally { await app.close(); }
  });

  it("rejects an unsigned transfer without state changes and recovers the signer of the same signed transfer", async function () {
    const app = await fixture();
    try {
      const alice = Wallet.createRandom().connect(app.provider);
      const bob = Wallet.createRandom();
      await app.connection.provider.request({ method: "hardhat_setBalance", params: [alice.address, `0x${parseEther("10").toString(16)}`] });
      const cards = new Contract(await app.deployed.getAddress(), app.artifact.abi, alice);
      const uuid = id("signature-test");
      await (await cards.issue(uuid, alice.address, 250)).wait();
      const before = await cards.getCard(uuid);
      const balanceBefore = await app.provider.getBalance(alice.address);
      const bobBalanceBefore = await app.provider.getBalance(bob.address);
      const request = {
        type: 0, chainId: 31337n, nonce: await alice.getNonce("pending"),
        to: await cards.getAddress(), gasLimit: 150_000n,
        gasPrice: (await app.provider.getFeeData()).gasPrice!,
        data: cards.interface.encodeFunctionData("transfer", [uuid, bob.address]),
      };
      const unsigned = Transaction.from(request);
      expect(unsigned.signature).to.equal(null);
      const response = await fetch(`${app.url}/rpc`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [unsigned.unsignedSerialized] }),
      });
      expect((await response.json()).error).to.deep.equal({ code: -32602, message: "Brak podpisu transakcji." });
      expect(await cards.getCard(uuid)).to.deep.equal(before);
      expect(await alice.getNonce("pending")).to.equal(request.nonce);
      expect(await app.provider.getBalance(alice.address)).to.equal(balanceBefore);

      const raw = await alice.signTransaction(request);
      const signed = Transaction.from(raw);
      expect(signed.unsignedHash).to.equal(unsigned.unsignedHash);
      expect(signed.signature).not.to.equal(null);
      expect(recoverAddress(signed.unsignedHash, signed.signature!)).to.equal(alice.address);
      expect(signed.from).to.equal(alice.address);
      const changed = Transaction.from({ ...request, data: cards.interface.encodeFunctionData("transfer", [uuid, alice.address]) });
      expect(recoverAddress(changed.unsignedHash, signed.signature!)).not.to.equal(alice.address);

      const transaction = await app.provider.broadcastTransaction(raw);
      const receipt = (await transaction.wait())!;
      expect(receipt.status).to.equal(1);
      expect(receipt.gasUsed).to.be.greaterThan(0n);
      expect(receipt.fee).to.be.greaterThan(0n);
      const rpcReceipt = await app.provider.send("eth_getTransactionReceipt", [transaction.hash]);
      expect(receipt.gasPrice).to.equal(BigInt(rpcReceipt.effectiveGasPrice));
      expect(receipt.gasUsed).to.equal(BigInt(rpcReceipt.gasUsed));
      expect(balanceBefore - await app.provider.getBalance(alice.address, receipt.blockNumber)).to.equal(receipt.fee);
      expect(await app.provider.getBalance(bob.address, receipt.blockNumber)).to.equal(bobBalanceBefore);
      expect([...(await cards.getCard(uuid))]).to.deep.equal([uuid, bob.address, 0n, 250n]);
    } finally { await app.close(); }
  });

  it("R7: rejects no signature, mines a genuinely signed unauthorized transfer as reverted, and accepts the owner", async function () {
    const app = await fixture();
    try {
      const [alice, bob, charlie] = Array.from({ length: 3 }, () => Wallet.createRandom().connect(app.provider));
      for (const wallet of [alice, bob, charlie]) {
        await app.connection.provider.request({ method: "hardhat_setBalance", params: [wallet.address, `0x${parseEther("10").toString(16)}`] });
      }
      const cards = new Contract(await app.deployed.getAddress(), app.artifact.abi, alice);
      const uuid = id("A2-R7");
      await (await cards.issue(uuid, alice.address, 250)).wait();
      const before = await cards.getCard(uuid);
      const request = {
        type: 0, chainId: 31337n, nonce: 0, to: await cards.getAddress(), gasLimit: 150_000n,
        gasPrice: (await app.provider.getFeeData()).gasPrice!,
        data: cards.interface.encodeFunctionData("transfer", [uuid, bob.address]),
      };
      const unsigned = await fetch(`${app.url}/rpc`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [Transaction.from(request).unsignedSerialized] }),
      });
      expect((await unsigned.json()).error.message).to.equal("Brak podpisu transakcji.");
      expect(await cards.getCard(uuid)).to.deep.equal(before);

      const charlieBalance = await app.provider.getBalance(charlie.address);
      const rawWrong = await charlie.signTransaction(request);
      expect(Transaction.from(rawWrong).from).to.equal(charlie.address);
      expect(Transaction.from(rawWrong).from).not.to.equal(before.owner);
      const wrong = await app.provider.broadcastTransaction(rawWrong);
      await assert.rejects(wrong.wait(), (error: unknown) => (error as { receipt?: { status: number } }).receipt?.status === 0);
      const receipt = (await app.provider.getTransactionReceipt(wrong.hash))!;
      expect(receipt.status).to.equal(0);
      expect(receipt.fee).to.be.greaterThan(0n);
      expect(charlieBalance - await app.provider.getBalance(charlie.address, receipt.blockNumber)).to.equal(receipt.fee);
      expect(await cards.getCard(uuid)).to.deep.equal(before);
      await assert.rejects(new Contract(await cards.getAddress(), app.artifact.abi, charlie).transfer.staticCall(uuid, bob.address), (error: unknown) => {
        const data = (error as { data?: string }).data;
        return !!data && cards.interface.parseError(data)?.name === "NotCardOwner";
      });
      expect(await app.provider.getLogs({ address: await cards.getAddress(), topics: [cards.interface.getEvent("Transferred")!.topicHash, uuid], fromBlock: 0 })).to.have.length(0);

      const ownerRequest = await alice.populateTransaction(await cards.transfer.populateTransaction(uuid, bob.address));
      const rawOwner = await alice.signTransaction(ownerRequest);
      expect(Transaction.from(rawOwner).from).to.equal(alice.address);
      const valid = await app.provider.broadcastTransaction(rawOwner);
      expect((await valid.wait())!.status).to.equal(1);
      expect([...(await cards.getCard(uuid))]).to.deep.equal([uuid, bob.address, 0n, 250n]);
    } finally { await app.close(); }
  });

  it("R8: resends identical signed bytes without a new signature or extra transfer, even after ownership returns", async function () {
    const app = await fixture();
    try {
      const [alice, bob] = Array.from({ length: 2 }, () => Wallet.createRandom().connect(app.provider));
      for (const wallet of [alice, bob]) {
        await app.connection.provider.request({ method: "hardhat_setBalance", params: [wallet.address, `0x${parseEther("10").toString(16)}`] });
      }
      const cards = new Contract(await app.deployed.getAddress(), app.artifact.abi, alice);
      const uuid = id("A2-R8");
      await (await cards.issue(uuid, alice.address, 250)).wait();
      const request = await alice.populateTransaction(await cards.transfer.populateTransaction(uuid, bob.address));
      const raw = await alice.signTransaction(request);
      const signed = Transaction.from(raw);
      const transaction = await app.provider.broadcastTransaction(raw);
      const receipt = (await transaction.wait())!;
      const filter = { address: await cards.getAddress(), topics: [cards.interface.getEvent("Transferred")!.topicHash, uuid], fromBlock: receipt.blockNumber };
      const replay = async () => {
        const before = await cards.getCard(uuid);
        const nonceBefore = await app.provider.getTransactionCount(alice.address, "latest");
        const balanceBefore = await app.provider.getBalance(alice.address);
        const logsBefore = await app.provider.getLogs(filter);
        const response = await fetch(`${app.url}/rpc`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [raw] }),
        });
        const result = await response.json();
        expect(result.error.code).to.equal(-32010);
        expect(result.error.data.transactionHash).to.equal(signed.hash);
        expect(result.error.data.nonce).to.equal(signed.nonce);
        expect(Transaction.from(raw).serialized).to.equal(raw);
        expect(await cards.getCard(uuid)).to.deep.equal(before);
        expect(await app.provider.getTransactionCount(alice.address, "latest")).to.equal(nonceBefore);
        expect(await app.provider.getBalance(alice.address)).to.equal(balanceBefore);
        expect(await app.provider.getLogs(filter)).to.have.length(logsBefore.length);
        expect((await app.provider.getLogs(filter)).filter((log) => log.transactionHash === signed.hash)).to.have.length(1);
      };
      await replay();
      expect((await cards.getCard(uuid)).owner).to.equal(bob.address);
      // The public-network nonce rule protects independently of our HTTP gateway.
      await assert.rejects(app.connection.provider.request({ method: "eth_sendRawTransaction", params: [raw] }), /nonce|known|already|imported/i);
      await (await new Contract(await cards.getAddress(), app.artifact.abi, bob).transfer(uuid, alice.address)).wait();
      await replay();
      expect((await cards.getCard(uuid)).owner).to.equal(alice.address);
    } finally { await app.close(); }
  });
});
