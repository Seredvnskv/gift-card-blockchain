import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getAddress, isHexString, isKeystoreJson, Transaction, Wallet } from "ethers";
import { DEMO_USERS } from "./setup-wallets.js";
import { walletPath } from "./wallet.js";
import { ContractsStore } from "./contracts-store.js";

type RpcRequest = { jsonrpc: string; id: number | string; method: string; params?: unknown[] };
type Rpc = (request: RpcRequest) => Promise<unknown>;
type GuiConfig = {
  mode: "demo" | "sepolia";
  chainId: number;
  contractAddress: string;
  users: { name: string; address: string | null; encrypted?: string; error?: string }[];
  abi: unknown[];
  bytecode: string;
};

export async function loadGuiWallets(directory = "wallets"): Promise<GuiConfig["users"]> {
  return Promise.all(DEMO_USERS.map(async (name) => {
    try {
      const json = await readFile(walletPath(name, directory), "utf8");
      const data = JSON.parse(json);
      const crypto = data.crypto ?? data.Crypto;
      if (!isKeystoreJson(json) || typeof crypto?.ciphertext !== "string") {
        throw new Error("Nieprawidłowy zaszyfrowany portfel.");
      }
      const address = getAddress(`0x${data.address}`);
      // Only keystore fields are sent; unrelated file fields are not exposed.
      const encrypted = JSON.stringify({ version: data.version, id: data.id, address: data.address, crypto });
      return { name, address, encrypted };
    } catch (error) {
      return {
        name, address: null,
        error: (error as NodeJS.ErrnoException).code === "ENOENT"
          ? `Brak wallets/${name}-wallet.json. Uruchom npm.cmd run setup:wallets i ponownie uruchom GUI.`
          : `Nie można wczytać zaszyfrowanego portfela ${name}. Sprawdź plik w folderze wallets i ponownie uruchom GUI.`,
      };
    }
  }));
}

const methods = new Set([
  "eth_chainId", "eth_blockNumber", "eth_getBalance", "eth_getCode", "eth_call",
  "eth_estimateGas", "eth_gasPrice", "eth_maxPriorityFeePerGas", "eth_feeHistory",
  "eth_getBlockByNumber", "eth_getTransactionCount", "eth_getTransactionByHash",
  "eth_getTransactionReceipt", "eth_sendRawTransaction", "eth_getLogs",
]);

export function rpcError(error: unknown) {
  const failure = error as { code?: number; message?: string; data?: unknown };
  const candidate = typeof failure.data === "object" && failure.data !== null
    ? (failure.data as { data?: unknown }).data : failure.data;
  const data = typeof candidate === "string" && /^0x[0-9a-f]*$/i.test(candidate) ? candidate : undefined;
  const message = /insufficient funds/i.test(failure.message ?? "") ? "insufficient funds for gas"
    : /nonce too low/i.test(failure.message ?? "") ? "nonce too low"
    : data ? "execution reverted" : "RPC request failed";
  return { code: failure.code ?? -32000, message, ...(data ? { data } : {}) };
}

async function saveDeployment(hash: unknown, config: GuiConfig, rpc: Rpc, store: ContractsStore, sessionId?: string) {
  if (typeof hash !== "string" || !isHexString(hash, 32)) throw new Error("Nieprawidłowy hash wdrożenia.");
  const response = await rpc({ jsonrpc: "2.0", id: "save-contract", method: "eth_getTransactionReceipt", params: [hash] }) as {
    result?: { status: string; to: string | null; contractAddress: string | null; from: string; transactionHash: string; blockNumber: string };
  };
  const receipt = response.result;
  if (!receipt || Number(receipt.status) !== 1 || receipt.to !== null || !receipt.contractAddress
    || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
    throw new Error("Brak potwierdzenia udanego wdrożenia kontraktu.");
  }
  return store.save({
    address: getAddress(receipt.contractAddress), transactionHash: receipt.transactionHash,
    deployer: getAddress(receipt.from), blockNumber: Number(receipt.blockNumber),
    chainId: config.chainId, network: config.mode,
    ...(config.mode === "demo" ? { sessionId } : {}), savedAt: new Date().toISOString(),
  });
}

export function createGuiServer(config: GuiConfig, rpc: Rpc, options: { store?: ContractsStore; sessionId?: string } = {}) {
  const store = options.store ?? new ContractsStore();
  const sessionId = config.mode === "demo" ? options.sessionId ?? randomUUID() : undefined;
  const files: Record<string, [string, string]> = {
    "/": ["gui/index.html", "text/html; charset=utf-8"],
    "/app.js": ["gui/app.js", "text/javascript; charset=utf-8"],
    "/styles.css": ["gui/styles.css", "text/css; charset=utf-8"],
    "/ethers.js": ["node_modules/ethers/dist/ethers.min.js", "text/javascript; charset=utf-8"],
  };
  return createServer(async (req, res) => {
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    try {
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) {
        json(403, { error: "Niedozwolony host." }); return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'");
      if (req.method === "GET" && req.url === "/api/config") { json(200, config); return; }
      if (req.method === "GET" && req.url === "/api/contracts/latest") {
        json(200, { contract: await store.latest(config.mode, config.chainId, sessionId) }); return;
      }
      if (req.method === "POST" && ["/rpc", "/api/contracts"].includes(req.url ?? "")) {
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
          json(403, { error: "Niedozwolone źródło żądania." }); return;
        }
        if (!req.headers["content-type"]?.startsWith("application/json")) {
          json(415, { error: "Wymagany JSON." }); return;
        }
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 131_072) { json(413, { error: "Za duże żądanie." }); return; }
        }
        const payload = JSON.parse(body);
        if (req.url === "/api/contracts") {
          json(201, { contract: await saveDeployment(payload.transactionHash, config, rpc, store, sessionId) }); return;
        }
        const request: RpcRequest = payload;
        if (!request || !methods.has(request.method) || request.jsonrpc !== "2.0") {
          json(200, { jsonrpc: "2.0", id: request?.id ?? null, error: { code: -32601, message: "Niedozwolona metoda RPC." } }); return;
        }
        if (request.method === "eth_sendRawTransaction") {
          const transaction = Transaction.from(String(request.params?.[0]));
          if (!transaction.signature) {
            json(200, { jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Brak podpisu transakcji." } }); return;
          }
          if (transaction.chainId !== BigInt(config.chainId)) {
            json(200, { jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Nieprawidłowa sieć transakcji." } }); return;
          }
          const nonceResponse = await rpc({
            jsonrpc: "2.0", id: "confirmed-nonce", method: "eth_getTransactionCount", params: [transaction.from, "latest"],
          }) as { result?: string };
          if (!nonceResponse.result || !/^0x[0-9a-f]+$/i.test(nonceResponse.result)) throw new Error("Nie można sprawdzić nonce.");
          const confirmedNonce = BigInt(nonceResponse.result);
          if (confirmedNonce > BigInt(transaction.nonce)) {
            json(200, {
              jsonrpc: "2.0", id: request.id,
              error: {
                code: -32010, message: "Nonce transakcji został już wykorzystany.",
                data: { transactionHash: transaction.hash, nonce: transaction.nonce, confirmedNonce: confirmedNonce.toString() },
              },
            }); return;
          }
        }
        json(200, await rpc(request)); return;
      }
      const file = files[req.url ?? ""];
      if (req.method !== "GET" || !file) { json(404, { error: "Nie znaleziono." }); return; }
      res.writeHead(200, { "Content-Type": file[1], "Cache-Control": "no-store" });
      res.end(await readFile(resolve(file[0])));
    } catch {
      if (!res.headersSent) json(500, { error: "Błąd lokalnego serwera. Sprawdź konfigurację i połączenie RPC." });
      else res.end();
    }
  });
}

async function main() {
  const demo = process.argv[2] === "--demo";
  if (process.argv.length > (demo ? 3 : 2)) throw new Error("Użycie: npm.cmd run gui lub npm.cmd run gui:demo");
  if (existsSync(".env")) process.loadEnvFile(".env");
  const artifact = JSON.parse(await readFile("artifacts/contracts/GiftCards.sol/GiftCards.json", "utf8"));
  const config: GuiConfig = {
    mode: demo ? "demo" : "sepolia", chainId: demo ? 31337 : 11155111,
    contractAddress: demo ? "" : process.env.GIFT_CARDS_ADDRESS?.trim() ?? "",
    users: [], abi: artifact.abi, bytecode: artifact.bytecode,
  };
  let rpc: Rpc;
  let closeNetwork: (() => Promise<void>) | undefined;
  let initialDeploymentHash: string | undefined;
  if (demo) {
    const { network } = await import("hardhat");
    const connection = await network.create({ network: "hardhatMainnet", override: { throwOnTransactionFailures: false } });
    closeNetwork = () => connection.close();
    for (const name of DEMO_USERS) {
      const wallet = Wallet.createRandom();
      await connection.provider.request({ method: "hardhat_setBalance", params: [wallet.address, "0x8ac7230489e80000"] });
      config.users.push({ name, address: wallet.address, encrypted: await wallet.encrypt("demo") });
    }
    const contract = await connection.ethers.deployContract("GiftCards");
    await contract.waitForDeployment();
    initialDeploymentHash = contract.deploymentTransaction()?.hash;
    config.contractAddress = await contract.getAddress();
    rpc = async (request) => {
      try {
        const result = await connection.provider.request({ method: request.method, params: request.params ?? [] });
        return { jsonrpc: "2.0", id: request.id, result };
      } catch (error) {
        return { jsonrpc: "2.0", id: request.id, error: rpcError(error) };
      }
    };
  } else {
    const url = process.env.SEPOLIA_RPC_URL_1?.trim();
    if (!url || new URL(url).protocol !== "https:") throw new Error("Uzupełnij SEPOLIA_RPC_URL_1 w .env adresem HTTPS do Sepolii.");
    config.users = await loadGuiWallets();
    rpc = async (request) => {
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request), signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("RPC niedostępne.");
      const data = await response.json();
      if (data.error) {
        // Keep revert data for decoding contract errors without exposing provider URLs.
        return { jsonrpc: "2.0", id: request.id, error: rpcError(data.error) };
      }
      return { jsonrpc: "2.0", id: request.id, result: data.result };
    };
    const chain = await rpc({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) as { result?: string };
    if (Number(chain.result) !== 11155111) throw new Error("RPC musi wskazywać Ethereum Sepolia (11155111).");
  }
  const store = new ContractsStore();
  const sessionId = demo ? randomUUID() : undefined;
  if (initialDeploymentHash) {
    // The automatic demo deployment is recorded as well, scoped to this temporary chain.
    await saveDeployment(initialDeploymentHash, config, rpc, store, sessionId);
  }
  const server = createGuiServer(config, rpc, { store, sessionId });
  server.listen(3000, "127.0.0.1", () => {
    console.log(`GUI: http://127.0.0.1:3000 | ${demo ? "DEMO lokalne, hasło portfeli: demo" : "Ethereum Sepolia"}`);
  });
  server.on("error", () => { console.error("Nie można uruchomić GUI. Sprawdź, czy port 3000 jest wolny."); process.exitCode = 1; });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { server.close(() => { void closeNetwork?.(); }); server.closeAllConnections(); });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error("Nie udało się uruchomić GUI. Sprawdź kompilację i SEPOLIA_RPC_URL_1 w .env. Użyj gui:demo do pracy lokalnej.");
    process.exitCode = 1;
  });
}
