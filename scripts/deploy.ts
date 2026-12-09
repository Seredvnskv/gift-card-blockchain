import { writeFile } from "node:fs/promises";
import { network } from "hardhat";

const connection = await network.connect();
try {
  if (connection.networkName !== "localhost") {
    throw new Error("Use npm run deploy: deployment is allowed only on localhost");
  }
  const { ethers } = connection;
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 31337n) throw new Error("Expected Hardhat Local chain ID 31337");
  const contract = await ethers.deployContract("GiftCards");
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  if (await ethers.provider.getCode(address) === "0x") throw new Error("Contract code missing");
  await writeFile(new URL("../deployment.local.json", import.meta.url),
    JSON.stringify({ address, chainId: chainId.toString() }, null, 2) + "\n");
  console.log(`DEPLOY · SUCCESS\nNetwork: Hardhat Local · ${chainId}\nContract: ${address}`);
  console.log(`Transaction: ${contract.deploymentTransaction()!.hash}`);
} finally {
  await connection.close();
}
