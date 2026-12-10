import {
  type Address, type Hex, type PublicClient, type TransactionReceipt,
  BaseError, isAddressEqual, parseTransaction, recoverTransactionAddress, slice,
} from "viem";
import type { SignedOp } from "./signed.ts";

type Client = Pick<PublicClient, "sendRawTransaction" | "getTransactionReceipt" | "getTransactionCount">;
type Pair = readonly [SignedOp, SignedOp];

export async function checkPair(ops: Pair): Promise<{ signer: Address; nonce: number; uuid: Hex }> {
  const [a, b] = ops.map((op) => parseTransaction(op.podpisanaTransakcja));
  const [signerA, signerB] = await Promise.all(
    ops.map((op) => recoverTransactionAddress({ serializedTransaction: op.podpisanaTransakcja as never })),
  );
  if (ops[0].podpisanaTransakcja === ops[1].podpisanaTransakcja) throw new Error("To jest ta sama operacja – potrzebne są dwie różne");
  if (signerA !== signerB) throw new Error("Obie operacje muszą być podpisane przez ten sam portfel");
  if (a.nonce !== b.nonce) throw new Error(`Operacje mają różne nonce (${a.nonce} i ${b.nonce}) – nie konfliktują`);
  const [uuidA, uuidB] = [a, b].map((tx) => slice(tx.data ?? "0x", 4, 36));
  if (!a.to || !b.to || !isAddressEqual(a.to, b.to) || uuidA !== uuidB)
    throw new Error("Operacje muszą dotyczyć tej samej karty w tym samym kontrakcie");
  return { signer: signerA, nonce: a.nonce!, uuid: uuidA };
}

export function broadcast(clients: readonly [Client, Client], ops: Pair) {
  return Promise.allSettled(ops.map((op, i) => clients[i].sendRawTransaction({ serializedTransaction: op.podpisanaTransakcja })));
}

async function receiptOrNull(client: Client, hash: SignedOp["hash"]): Promise<TransactionReceipt | null> {
  try {
    return await client.getTransactionReceipt({ hash });
  } catch {
    return null;
  }
}

export async function findWinner(clients: readonly [Client, Client], ops: Pair, signer: Address, nonce: number) {
  for (const [winner, op] of ops.entries()) {
    const receipts = await Promise.all(clients.map((c) => receiptOrNull(c, op.hash)));
    const [r1, r2] = receipts;
    if (!r1 || !r2 || r1.blockHash !== r2.blockHash) continue;
    const counts = await Promise.all(
      clients.map((c) => c.getTransactionCount({ address: signer, blockTag: "latest" }).catch(() => 0)),
    );
    if (counts.some((n) => n <= nonce)) return null;
    return { winner, loser: 1 - winner, receipt: r1 };
  }
  return null;
}

export function rpcError(err: unknown): string {
  if (err instanceof BaseError) return err.details || err.shortMessage;
  return err instanceof Error ? err.message.split("\n")[0] : String(err);
}
