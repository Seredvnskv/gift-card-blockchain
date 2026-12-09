/** Sprawdzenie przed prezentacją: oba RPC działają, wskazują tę samą sieć, użytkownicy mają gas. */
import { type Hex, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { USERS, chain, rpcClients, rpcUrls, walletFor } from "../src/chain.ts";

console.log(`Sieć: ${chain.name} (chainId ${chain.id})\n`);

for (const [i, client] of rpcClients.entries()) {
  const host = new URL(rpcUrls[i]).host;
  try {
    const [chainId, block] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
    const ok = chainId === chain.id ? "OK" : `ZŁY chainId ${chainId}`;
    console.log(`RPC ${i + 1} ${host.padEnd(32)} ${ok}, blok ${block}`);
  } catch (e) {
    console.log(`RPC ${i + 1} ${host.padEnd(32)} NIEDOSTĘPNY: ${(e as Error).message.split("\n")[0]}`);
  }
}

console.log();
const deployerKey = process.env.DEPLOYER_PRIVATE_KEY ?? "";
if (/^0x[0-9a-fA-F]{64}$/.test(deployerKey)) {
  const { address } = privateKeyToAccount(deployerKey as Hex);
  const balance = await rpcClients[0].getBalance({ address });
  console.log(`${"deployer".padEnd(8)} ${address}  ${formatEther(balance)} ETH`);
} else {
  console.log(`${"deployer".padEnd(8)} brak klucza – uruchom npm run deployer:create`);
}
for (const user of USERS) {
  try {
    const { address } = walletFor(user).account;
    const balance = await rpcClients[0].getBalance({ address });
    console.log(`${user.padEnd(8)} ${address}  ${formatEther(balance)} ETH`);
  } catch (e) {
    console.log(`${user.padEnd(8)} ${(e as Error).message}`);
  }
}
