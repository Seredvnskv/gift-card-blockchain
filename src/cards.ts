import {
  type Address,
  type Hash,
  type Hex,
  BaseError,
  ContractFunctionRevertedError,
} from "viem";
import {
  type UserName,
  type Wallet,
  deployerWallet,
  freshNonce,
  giftCardsAbi,
  giftCardsAddress,
  lastSendRpc,
  publicClient,
  readFresh,
  type rpcClients,
} from "./chain.ts";
import { addressOf, nameOf } from "./users.ts";

export { addressOf, nameOf };

export const STATUS = ["ACTIVE", "REDEEMED"] as const;

export type CardState = {
  uuid: Hex;
  owner: Address;
  ownerName: string;
  status: (typeof STATUS)[number];
  value: bigint;
};

export type OpResult =
  | { ok: true; hash: Hash; blockNumber: bigint }
  | { ok: false; reason: string; hash?: Hash };

/**
 * Stan karty albo `null`, jeśli nie istnieje. Odczyt w świeżym bloku (patrz readFresh w chain.ts),
 * nie starszym niż `minBlock` – po operacji podajemy blok, w którym się znalazła.
 */
export async function getCard(uuid: Hex, minBlock?: bigint): Promise<CardState | null> {
  try {
    const card = await readFresh(
      (blockNumber) =>
        publicClient.readContract({ ...contract(), functionName: "getCard", args: [uuid], blockNumber }),
      minBlock,
    );
    return {
      uuid: card.uuid,
      owner: card.owner,
      ownerName: nameOf(card.owner),
      status: STATUS[card.status],
      value: card.value,
    };
  } catch (err) {
    if (revertReason(err)?.startsWith("CardNotFound")) return null;
    throw err;
  }
}

/**
 * Stan karty odczytany wyłącznie przez jedno, wskazane RPC (bez fallbacku) – do porównania
 * niezależnych źródeł (R11). Zwraca numer bloku, w którym czytano, i stan albo `null` (brak karty).
 */
/** Stan karty odczytany przez jedno RPC – w najnowszym bloku albo w bloku `at` (np. finalnym, T14). */
export async function getCardVia(client: (typeof rpcClients)[number], uuid: Hex, at?: bigint) {
  const blockNumber = at ?? (await client.getBlockNumber({ cacheTime: 0 }));
  try {
    const card = await client.readContract({ ...contract(), functionName: "getCard", args: [uuid], blockNumber });
    const state: CardState = {
      uuid: card.uuid,
      owner: card.owner,
      ownerName: nameOf(card.owner),
      status: STATUS[card.status],
      value: card.value,
    };
    return { blockNumber, card: state };
  } catch (err) {
    if (revertReason(err)?.startsWith("CardNotFound")) return { blockNumber, card: null };
    throw err;
  }
}

/** Stan karty zaraz po operacji zapisanej w bloku `blockNumber`. */
export function getCardAfter(uuid: Hex, blockNumber: bigint) {
  return getCard(uuid, blockNumber);
}

/** Wydanie karty – podpisuje deployer („sklep”). */
export function issue(uuid: Hex, recipient: UserName, value: bigint) {
  const wallet = deployerWallet();
  return execute(async () => {
    const { request } = await readFresh((blockNumber) =>
      publicClient.simulateContract({
        ...contract(),
        functionName: "issue",
        args: [uuid, addressOf(recipient), value],
        account: wallet.account,
        blockNumber,
      }),
    );
    return wallet.writeContract({ ...request, nonce: await freshNonce(wallet.account.address) });
  });
}

/** Wykorzystanie karty – podpisuje portfel użytkownika odblokowany jego hasłem. */
export function redeem(wallet: Wallet, uuid: Hex) {
  return execute(async () => {
    const { request } = await readFresh((blockNumber) =>
      publicClient.simulateContract({
        ...contract(),
        functionName: "redeem",
        args: [uuid],
        account: wallet.account,
        blockNumber,
      }),
    );
    return wallet.writeContract({ ...request, nonce: await freshNonce(wallet.account.address) });
  });
}

async function execute(simulateAndSend: () => Promise<Hash>): Promise<OpResult> {
  let hash: Hash;
  try {
    hash = await simulateAndSend();
  } catch (err) {
    const reason = revertReason(err);
    if (reason) return { ok: false, reason };
    throw err;
  }

  console.log(`  tx wysłana przez ${lastSendRpc() ?? "RPC"}: ${txUrl(hash)}`);
  console.log("  czekam na potwierdzenie w bloku…");
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status === "success") return { ok: true, hash, blockNumber: receipt.blockNumber };
  return { ok: false, reason: "transakcja odrzucona przez kontrakt w bloku", hash };
}

function contract() {
  return { address: giftCardsAddress(), abi: giftCardsAbi() };
}

export function revertReason(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError) || !revert.data) return null;

  const { errorName, args = [], abiItem } = revert.data;
  const inputs = "inputs" in abiItem ? abiItem.inputs : [];
  const params = args.map((value, i) => {
    const shown = typeof value === "string" && value.length === 42 ? nameOf(value as Address) : String(value);
    return `${inputs[i]?.name ?? i}=${shown}`;
  });
  return params.length ? `${errorName}(${params.join(", ")})` : errorName;
}

export function txUrl(hash: Hash) {
  return `${publicClient.chain.blockExplorers?.default.url}/tx/${hash}`;
}
