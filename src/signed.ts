import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  type Address,
  type Hash,
  type Hex,
  BaseError,
  createWalletClient,
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
} from "viem";
import { type OpResult, addressOf, nameOf, revertReason, txUrl } from "./cards.ts";
import {
  type UserName,
  type Wallet,
  chain,
  freshNonce,
  giftCardsAbi,
  giftCardsAddress,
  lastSendRpc,
  publicClient,
  transport,
} from "./chain.ts";

const OPS_DIR = "ops";

export type SignedOp = {
  opis: string;
  uuid: Hex;
  podpisujacy: Address;
  kontrakt: Address;
  nonce: number;
  chainId: number;
  hash: Hash;
  podpisanaTransakcja: Hex;
};

/**
 * Podpisuje transfer portfelem użytkownika (odblokowanym jego hasłem) i zapisuje podpisaną
 * transakcję do ops/. `nonce` można podać ręcznie (T13: dwie konfliktujące operacje z tym samym nonce).
 */
export async function signTransfer(
  wallet: Wallet,
  from: UserName,
  uuid: Hex,
  to: UserName,
  label: string,
  nonce?: number,
): Promise<string> {
  const data = encodeFunctionData({ abi: giftCardsAbi(), functionName: "transfer", args: [uuid, addressOf(to)] });

  const request = await wallet.prepareTransactionRequest({
    account: wallet.account,
    chain,
    to: giftCardsAddress(),
    data,
    gas: 100_000n,
    nonce: nonce ?? (await freshNonce(wallet.account.address)),
  });
  request.maxFeePerGas = request.maxFeePerGas * 2n;

  const signed = await wallet.signTransaction(request);

  const op: SignedOp = {
    opis: `TRANSFER ${label}: ${from} -> ${to}`,
    uuid,
    podpisujacy: wallet.account.address,
    kontrakt: giftCardsAddress(),
    nonce: request.nonce,
    chainId: chain.id,
    hash: keccak256(signed),
    podpisanaTransakcja: signed,
  };

  mkdirSync(OPS_DIR, { recursive: true });
  let file = `${OPS_DIR}/${label}-${from}-${to}.json`;
  for (let i = 2; existsSync(file); i++) file = `${OPS_DIR}/${label}-${from}-${to}-${i}.json`;
  writeFileSync(file, JSON.stringify(op, null, 2) + "\n");
  return file;
}

export function loadOp(file: string): SignedOp {
  if (!existsSync(file)) throw new Error(`Nie ma pliku ${file}`);
  return JSON.parse(readFileSync(file, "utf8"));
}

const LAST_OP = `${OPS_DIR}/last`;

export function saveLastOp(file: string) {
  mkdirSync(OPS_DIR, { recursive: true });
  writeFileSync(LAST_OP, file + "\n");
}

export function lastOpFile(): string {
  if (!existsSync(LAST_OP)) throw new Error("Brak zapisanej operacji – najpierw wykonaj transfer");
  return readFileSync(LAST_OP, "utf8").trim();
}

export async function sendSigned(op: SignedOp): Promise<OpResult> {
  let hash: Hash;
  try {
    hash = await publicClient.sendRawTransaction({ serializedTransaction: op.podpisanaTransakcja });
  } catch (err) {
    const minedIn = await minedBlock(op.hash);
    return { ok: false, reason: rpcRejection(err, minedIn), hash: minedIn !== null ? op.hash : undefined };
  }

  console.log(`  tx wysłana przez ${lastSendRpc() ?? "RPC"}: ${txUrl(hash)}`);
  console.log("  czekam na potwierdzenie w bloku…");
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.transactionHash !== hash)
    return { ok: false, reason: `transakcja zastąpiona przez ${receipt.transactionHash}; jej receipt nie potwierdza wysłanej operacji`, hash };
  if (receipt.status === "success") return { ok: true, hash, blockNumber: receipt.blockNumber };
  const why = await revertReasonInBlock(op, receipt.blockNumber);
  return { ok: false, reason: `kontrakt odrzucił transakcję w bloku ${receipt.blockNumber}${why ? `: ${why}` : ""}`, hash };
}

async function revertReasonInBlock(op: SignedOp, blockNumber: bigint): Promise<string | null> {
  const tx = parseTransaction(op.podpisanaTransakcja);
  const abi = giftCardsAbi();
  try {
    const { functionName, args } = decodeFunctionData({ abi, data: tx.data ?? "0x" });
    await publicClient.simulateContract({
      address: tx.to!,
      abi,
      functionName,
      args,
      account: op.podpisujacy,
      blockNumber: blockNumber - 1n,
    } as never);
    return null;
  } catch (err) {
    return revertReason(err);
  }
}


export async function sendUnsigned(from: UserName, uuid: Hex, to: UserName): Promise<OpResult> {
  const noKeyWallet = createWalletClient({ account: addressOf(from), chain, transport });
  try {
    const hash = await noKeyWallet.writeContract({
      address: giftCardsAddress(),
      abi: giftCardsAbi(),
      functionName: "transfer",
      args: [uuid, addressOf(to)],
    });
    return { ok: true, hash, blockNumber: (await publicClient.waitForTransactionReceipt({ hash })).blockNumber };
  } catch (err) {
    const details = err instanceof BaseError ? err.details || err.shortMessage : String(err);
    return { ok: false, reason: `RPC odrzuciło transakcję bez podpisu (${details})` };
  }
}

export async function inspectOp(op: SignedOp) {
  const tx = parseTransaction(op.podpisanaTransakcja);
  const signer = await recoverTransactionAddress({ serializedTransaction: op.podpisanaTransakcja as never });
  const call = decodeFunctionData({ abi: giftCardsAbi(), data: tx.data ?? "0x" });
  return {
    signer,
    signerName: nameOf(signer),
    nonce: tx.nonce,
    chainId: tx.chainId,
    to: tx.to,
    call: `${call.functionName}(${(call.args ?? []).map((a) => (typeof a === "string" && a.length === 42 ? nameOf(a as Address) : String(a))).join(", ")})`,
  };
}

function rpcRejection(err: unknown, minedIn: bigint | null): string {
  const text = err instanceof BaseError ? err.details || err.shortMessage : String(err);
  if (minedIn !== null)
    return `powtórka – ta operacja z tym podpisem została już wykonana w bloku ${minedIn}, nonce zużyty (sieć: ${text})`;
  if (/nonce too low|nonce.*(used|already)|already been used/i.test(text))
    return `nonce zużyty – konto wykonało już inną transakcję z tym nonce (sieć: ${text})`;
  if (/already known|known transaction|already imported/i.test(text))
    return `dokładnie ta sama transakcja już czeka w sieci, duplikat odrzucony (sieć: ${text})`;
  if (/invalid (sender|signature)/i.test(text)) return `nieprawidłowy podpis (sieć: ${text})`;
  return `sieć odrzuciła transakcję (${text})`;
}

async function minedBlock(hash: Hash): Promise<bigint | null> {
  try {
    return (await publicClient.getTransactionReceipt({ hash })).blockNumber;
  } catch {
    return null;
  }
}
