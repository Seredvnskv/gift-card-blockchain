import {
  type Address,
  type Hash,
  type Hex,
  BaseError,
  ContractFunctionRevertedError,
  isAddressEqual,
} from "viem";
import {
  type Actor,
  USERS,
  type UserName,
  freshNonce,
  giftCardsAbi,
  giftCardsAddress,
  publicClient,
  readFresh,
  walletFor,
} from "./chain.ts";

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


export function addressOf(who: Actor): Address {
  return walletFor(who).account.address;
}

export function nameOf(address: Address): string {
  for (const who of [...USERS, "deployer"] as const) {
    if (isAddressEqual(address, addressOf(who))) return who;
  }
  return address;
}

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

/** Stan karty zaraz po operacji zapisanej w bloku `blockNumber`. */
export function getCardAfter(uuid: Hex, blockNumber: bigint) {
  return getCard(uuid, blockNumber);
}

export function issue(issuer: Actor, uuid: Hex, recipient: UserName, value: bigint) {
  const wallet = walletFor(issuer);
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

export function transfer(from: UserName, uuid: Hex, to: UserName) {
  const wallet = walletFor(from);
  return execute(async () => {
    const { request } = await readFresh((blockNumber) =>
      publicClient.simulateContract({
        ...contract(),
        functionName: "transfer",
        args: [uuid, addressOf(to)],
        account: wallet.account,
        blockNumber,
      }),
    );
    return wallet.writeContract({ ...request, nonce: await freshNonce(wallet.account.address) });
  });
}

export function redeem(by: UserName, uuid: Hex) {
  const wallet = walletFor(by);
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

  console.log(`  tx wysłana: ${txUrl(hash)}`);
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
