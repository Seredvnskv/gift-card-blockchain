import "dotenv/config";
import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    profiles: {
      default: { version: "0.8.28" },
      production: {
        version: "0.8.28",
        settings: { optimizer: { enabled: true, runs: 200 } },
      },
    },
  },
  networks: {
    // Lokalny, symulowany łańcuch do testów jednostkowych (czysty stan przy każdym uruchomieniu).
    hardhatMainnet: { type: "edr-simulated", chainType: "l1" },

    // Sieć testowa Ethereum Sepolia – deploy idzie przez RPC nr 1. Oba RPC używa aplikacja (src/chain.ts).
    sepolia: {
      type: "http",
      chainType: "l1",
      chainId: 11155111,
      url: configVariable("RPC_URL_1"),
      accounts: [configVariable("DEPLOYER_PRIVATE_KEY")],
    },
  },
  // Weryfikacja kodu źródłowego na Etherscan (`npm run verify`) – umożliwia odczyt stanu
  // kontraktu w zakładce "Read Contract" na sepolia.etherscan.io (T10, T11).
  verify: {
    etherscan: { apiKey: configVariable("ETHERSCAN_API_KEY") },
  },
});
