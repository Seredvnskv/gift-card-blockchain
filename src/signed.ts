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
import { type OpResult, addressOf, nameOf, txUrl } from "./cards.ts";
import {
  type UserName,
  chain,
  freshNonce,
  giftCardsAbi,
  giftCardsAddress,
  publicClient,
  transport,
  walletFor,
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

export async function signTransfer(from: UserName, uuid: Hex, to: UserName, label: string): Promise<string> {
  const wallet = walletFor(from);
  const data = encodeFunctionData({ abi: giftCardsAbi(), functionName: "transfer", args: [uuid, addressOf(to)] });

  const request = await wallet.prepareTransactionRequest({
    account: wallet.account,
    chain,
    to: giftCardsAddress(),
    data,
    gas: 100_000n,
    nonce: await freshNonce(wallet.account.address),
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

export async function sendSigned(op: SignedOp): Promise<OpResult> {
  let hash: Hash;
  try {
    hash = await publicClient.sendRawTransaction({ serializedTransaction: op.podpisanaTransakcja });
  } catch (err) {
    const reason = rpcRejection(err);
    if (reason) return { ok: false, reason };
    throw err;
  }

  console.log(`  tx wysłana: ${txUrl(hash)}`);
  console.log("  czekam na potwierdzenie w bloku…");
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status === "success") return { ok: true, hash, blockNumber: receipt.blockNumber };
  return { ok: false, reason: "kontrakt odrzucił transakcję w bloku (szczegóły w explorerze)", hash };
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

function rpcRejection(err: unknown): string | null {
  const text = err instanceof BaseError ? `${err.details} ${err.shortMessage}` : String(err);
  if (/nonce too low|nonce.*(used|already)|already been used/i.test(text))
    return "nonce zużyty – ta operacja z tym podpisem została już wykonana (powtórka odrzucona)";
  if (/already known|known transaction|already imported/i.test(text))
    return "dokładnie ta sama transakcja już czeka w sieci (duplikat odrzucony)";
  if (/invalid (sender|signature)/i.test(text)) return "nieprawidłowy podpis";
  return null;
}
