import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { type Hex } from "viem";
import { type CardState, type OpResult, getCard, getCardAfter, issue, redeem, txUrl } from "./cards.ts";
import { chain, giftCardsAddress, isUser, type UserName } from "./chain.ts";
import { getHistory } from "./history.ts";
import { allLabels, labelOf, newUuid, resolveCard, saveLabel } from "./labels.ts";
import { inspectOp, lastOpFile, loadOp, saveLastOp, sendSigned, sendUnsigned, signTransfer } from "./signed.ts";

const USAGE = `Polecenia:
  issue <etykieta> <odbiorca> [--value <PLN>]   wydanie nowej karty (podpisuje deployer)
  transfer <karta> <od> <do>                    <od> podpisuje transfer swoim kluczem, zapis do ops/ i wysłanie
  transfer <karta> <od> <do> --unsigned         próba transferu bez podpisu <od>
  redeem <karta> <użytkownik>                   wykorzystanie karty
  show <karta>                                  stan karty
  list                                          wszystkie etykiety i stan kart
  history <karta>                               chronologiczna historia operacji karty (z blockchaina)

  replay [plik]                                 ponowne wysłanie tej samej podpisanej operacji (domyślnie ostatniej)
  inspect [plik]                                kto podpisał operację (domyślnie ostatnią) – adres z podpisu
  help                                          pomoc
  exit                                          wyjście

<karta> to etykieta (np. A1) albo pełny uuid 0x…; użytkownicy: alice, bob, charlie`;

console.log(`Sieć: ${chain.name}, kontrakt: ${giftCardsAddress()}\n`);

const cliArgs = process.argv.slice(2);
if (cliArgs.length > 0) {
  const ok = await runSafely(cliArgs);
  process.exitCode = ok ? 0 : 1;
} else {
  await interactive();
}

async function interactive() {
  console.log(`${USAGE}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "karty> " });
  rl.on("SIGINT", () => rl.close());
  let closed = false;
  rl.on("close", () => (closed = true));

  rl.prompt();
  for await (const line of rl) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens[0] === "exit" || tokens[0] === "quit") break;
    if (tokens.length > 0) {
      await runSafely(tokens);
      console.log();
    }
    if (!closed) rl.prompt();
  }
  rl.close();
}

async function runSafely(tokens: string[]): Promise<boolean> {
  try {
    await runCommand(tokens);
    return true;
  } catch (err) {
    console.error(`BŁĄD: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

async function runCommand(tokens: string[]) {
  const { positionals, values } = parseArgs({
    args: tokens,
    allowPositionals: true,
    options: { value: { type: "string", default: "100" }, unsigned: { type: "boolean", default: false } },
  });
  const [command, ...rest] = positionals;

  switch (command) {
    case "issue": {
      const [label, recipient] = args(command, rest, 2);
      if (allLabels()[label]) throw new Error(`Etykieta ${label} jest już zajęta`);
      const uuid = newUuid();
      console.log(`ISSUE ${label}: deployer wydaje kartę dla ${user(recipient)} (wartość ${values.value} PLN)`);
      console.log(`  uuid: ${uuid}`);
      const result = await issue("deployer", uuid, user(recipient), BigInt(values.value));
      if (result.ok) saveLabel(label, uuid);
      await report(result, uuid);
      break;
    }
    case "transfer": {
      const [card, from, to] = args(command, rest, 3);
      const uuid = resolveCard(card);
      if (values.unsigned) {
        console.log(`TRANSFER ${card}: ${user(from)} -> ${user(to)} BEZ podpisu ${from} (prosimy węzeł RPC, żeby wysłał ją bez klucza)`);
        await report(await sendUnsigned(user(from), uuid, user(to)), uuid);
        break;
      }
      console.log(`TRANSFER ${card}: ${user(from)} -> ${user(to)}, podpis kluczem wallets/${from}.key`);
      const file = await signTransfer(user(from), uuid, user(to), card);
      const op = loadOp(file);
      const { signerName } = await inspectOp(op);
      console.log(`  zapisano operację z podpisem: ${file} (nonce ${op.nonce})`);
      console.log(`  podpisane przez: ${signerName}  <- adres odzyskany z podpisu`);
      saveLastOp(file);
      await report(await sendSigned(op), uuid);
      break;
    }
    case "redeem": {
      const [card, by] = args(command, rest, 2);
      const uuid = resolveCard(card);
      console.log(`REDEEM ${card}: ${user(by)} wykorzystuje kartę`);
      await report(await redeem(user(by), uuid), uuid);
      break;
    }
    case "show": {
      const [card] = args(command, rest, 1);
      printCard(await getCard(resolveCard(card)));
      break;
    }
    case "history": {
      const [card] = args(command, rest, 1);
      const uuid = resolveCard(card);
      const entries = await getHistory(uuid);
      console.log(`Historia ${labelOf(uuid) ?? card} (${uuid}) – ${entries.length} operacji, odczyt ze zdarzeń kontraktu:\n`);
      if (entries.length === 0) console.log("  brak operacji – karta nie istnieje");
      for (const [i, e] of entries.entries()) {
        const who = e.to ? `${e.from} -> ${e.to}` : e.from;
        const value = e.value !== undefined ? `, ${e.value} PLN` : "";
        console.log(`${i + 1}. ${e.type.padEnd(8)} ${who}${value}`);
        console.log(`   blok ${e.blockNumber}, ${e.timestamp.toISOString()}`);
        console.log(`   id operacji: ${e.opId}`);
        console.log(`   ${txUrl(e.txHash)}`);
      }
      console.log("\nAktualny stan:");
      printCard(await getCard(uuid));
      break;
    }
    case "list": {
      const labels = Object.entries(allLabels());
      if (labels.length === 0) console.log("Brak kart dla tego kontraktu.");
      for (const [label, uuid] of labels) {
        const card = await getCard(uuid);
        console.log(`${label.padEnd(4)} ${card ? `${card.ownerName.padEnd(8)} ${card.status}` : "nie istnieje"}  ${uuid}`);
      }
      break;
    }
    case "replay": {
      const [file = lastOpFile()] = args(command, rest, 0, 1);
      const op = loadOp(file);
      if (op.kontrakt.toLowerCase() !== giftCardsAddress().toLowerCase())
        throw new Error(`Operacja ${file} jest podpisana dla innego kontraktu (${op.kontrakt}) – wykonaj transfer ponownie`);
      console.log(`REPLAY ${file}: ${op.opis} – te same bajty i ten sam podpis, bez nowego podpisywania`);
      console.log(`  nonce: ${op.nonce}, hash: ${op.hash}`);
      await report(await sendSigned(op), op.uuid);
      break;
    }
    case "inspect": {
      const [file = lastOpFile()] = args(command, rest, 0, 1);
      const info = await inspectOp(loadOp(file));
      console.log(`Operacja z pliku ${file}:`);
      console.log(`  wywołanie:        ${info.call}`);
      console.log(`  kontrakt:         ${info.to}`);
      console.log(`  nonce / chainId:  ${info.nonce} / ${info.chainId}`);
      console.log(`  podpisane przez:  ${info.signerName} (${info.signer})  <- adres odzyskany z podpisu ECDSA`);
      break;
    }
    case "help":
      console.log(USAGE);
      break;
    default:
      throw new Error(`Nieznane polecenie „${command}”. Wpisz help, aby zobaczyć listę poleceń.`);
  }
}

async function report(result: OpResult, uuid: Hex) {
  if (result.ok) {
    console.log(`\nSUCCESS  (blok ${result.blockNumber}, ${txUrl(result.hash)})`);
  } else {
    console.log(`\nREJECTED  powód: ${result.reason}`);
    if (result.hash) console.log(`   ${txUrl(result.hash)}`);
  }
  console.log("\nStan karty po operacji:");
  printCard(result.ok ? await getCardAfter(uuid, result.blockNumber) : await getCard(uuid));
}

function printCard(card: CardState | null) {
  if (!card) {
    console.log("  karta nie istnieje");
    return;
  }
  const label = labelOf(card.uuid);
  console.log(`  karta:      ${label ? `${label} ` : ""}(${card.uuid})`);
  console.log(`  właściciel: ${card.ownerName}${card.ownerName === card.owner ? "" : ` (${card.owner})`}`);
  console.log(`  status:     ${card.status}`);
  console.log(`  wartość:    ${card.value} PLN`);
}

function args(command: string, list: string[], min: number, max = min): string[] {
  if (list.length < min || list.length > max) throw new Error(`Złe argumenty polecenia „${command}”.\n\n${USAGE}`);
  return list;
}

function user(name: string): UserName {
  const lower = name.toLowerCase();
  if (!isUser(lower)) throw new Error(`Nieznany użytkownik „${name}” – dostępni: alice, bob, charlie`);
  return lower;
}
