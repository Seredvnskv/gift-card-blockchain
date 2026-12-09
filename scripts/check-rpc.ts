import { FetchRequest, JsonRpcProvider } from "ethers";

const SEPOLIA_CHAIN_ID = 11155111n;
const names = ["SEPOLIA_RPC_URL_1", "SEPOLIA_RPC_URL_2"] as const;

function readUrl(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Uzupełnij ${name} w .env.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} musi być poprawnym adresem HTTPS.`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`${name} musi korzystać z HTTPS.`);
  }
  return value;
}

async function main(): Promise<void> {
  const urls = names.map(readUrl);
  if (new URL(urls[0]!).hostname === new URL(urls[1]!).hostname) {
    throw new Error("Wybierz RPC od dwóch niezależnych dostawców z różnymi hostami.");
  }

  const providers = urls.map((url) => {
    const request = new FetchRequest(url);
    request.timeout = 15_000;
    return new JsonRpcProvider(request, undefined, { batchMaxCount: 1 });
  });

  try {
    const results = await Promise.allSettled(providers.map(async (provider, i) => {
      const network = await provider.getNetwork();
      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error("Nieprawidłowa sieć.");
      }
      const block = await provider.getBlock("finalized");
      if (!block?.hash) throw new Error("Brak finalnego bloku.");
      console.log(`SUCCESS RPC ${i + 1}: Sepolia, finalny blok ${block.number}.`);
      return block;
    }));

    // Nie wypisujemy błędów dostawców: mogą zawierać URL z kluczem API.
    for (const [i, result] of results.entries()) {
      if (result.status === "rejected") {
        console.error(`FAILED RPC ${i + 1}: sprawdź adres, dostęp do sieci, chain ID i obsługę finalized.`);
      }
    }
    const blocks = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    if (blocks.length !== 2) throw new Error("Nie potwierdzono poprawności obu RPC.");

    const height = Math.min(...blocks.map((block) => block.number));
    const common = await Promise.all(providers.map((provider) => provider.getBlock(height)));
    if (!common[0]?.hash || common[0].hash !== common[1]?.hash) {
      throw new Error("RPC nie potwierdziły zgodnego hasha wspólnego finalnego bloku.");
    }
    console.log(`SUCCESS: oba RPC wskazują blok ${height}, hash ${common[0].hash}.`);
    console.log("Niezależność dostawców należy potwierdzić na podstawie wybranych usług.");
  } finally {
    providers.forEach((provider) => provider.destroy());
  }
}

main().catch((error: unknown) => {
  // Tylko własne komunikaty walidacji są bezpieczne do pokazania.
  const message = error instanceof Error ? error.message : "";
  const safe = /^(Uzupełnij |SEPOLIA_RPC_URL_|Wybierz RPC |Nie potwierdzono |RPC nie potwierdziły )/.test(message);
  console.error(`FAILED: ${safe ? message : "Nie udało się sprawdzić RPC. Sprawdź połączenie i konfigurację dostawców."}`);
  process.exitCode = 1;
});
