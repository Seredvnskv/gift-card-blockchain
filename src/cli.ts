import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { type Interface, createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { type CardState, type OpResult, getCard, getCardAfter, getCardVia, issue, redeem, txUrl } from "./cards.ts";
import {
  USERS,
  type UserName,
  type Wallet,
  chain,
  giftCardsAddress,
  isRpcEnabled,
  isUser,
  rpcClients,
  rpcLabel,
  rpcUrls,
  setRpcEnabled,
  userWallet,
} from "./chain.ts";
import { getHistory } from "./history.ts";
import {
  decryptKey,
  encryptKey,
  hasKeystore,
  keystorePath,
  loadKeystore,
  saveKeystore,
} from "./keystore.ts";
import { saveUserAddress } from "./users.ts";
import { allLabels, labelOf, newUuid, resolveCard, saveLabel } from "./labels.ts";
import { inspectOp, lastOpFile, loadOp, saveLastOp, sendSigned, sendUnsigned, signTransfer } from "./signed.ts";

const USAGE = `Polecenia:
  issue <etykieta> <odbiorca> [--value <PLN>]   wydanie nowej karty (podpisuje deployer)
  transfer <karta> <od> <do>                    hasło <od> → podpis jego portfelem, zapis do ops/ i wysłanie
  transfer <karta> <od> <do> --unsigned         próba transferu bez podpisu <od>
  redeem <karta> <użytkownik>                   hasło użytkownika → wykorzystanie karty
  sign transfer <karta> <od> <do> [--nonce N]   hasło <od> → podpis do ops/, bez wysyłania
  send <plik>                                   wysłanie podpisanej operacji z pliku
  show <karta>                                  stan karty
  list                                          wszystkie etykiety i stan kart
  history <karta>                               chronologiczna historia operacji karty (z blockchaina)
  compare <karta>                               stan karty osobno z RPC 1 i RPC 2 + porównanie (T11)
  rpc                                           stan punktów dostępu RPC
  rpc off <1|2> / rpc on <1|2>                  odłączenie / przywrócenie RPC (T12)

  replay [plik]                                 ponowne wysłanie tej samej podpisanej operacji (domyślnie ostatniej)
  inspect [plik]                                kto podpisał operację (domyślnie ostatnią) – adres z podpisu

  wallet list                                   portfele użytkowników (adres, plik)
  wallet create <użytkownik>                    nowy klucz zaszyfrowany hasłem użytkownika
  wallet import <użytkownik> <plik.key>         zaszyfrowanie istniejącego klucza i usunięcie jawnego pliku
  help                                          pomoc
  exit                                          wyjście

<karta> to etykieta (np. A1) albo pełny uuid 0x…; użytkownicy: alice, bob, charlie`;

console.log(`Sieć: ${chain.name}, kontrakt: ${giftCardsAddress()}\n`);

/*
 * Wejście z terminala: jedno źródło linii dla poleceń i haseł. Hasło wpisuje się z wyłączonym
 * echem (nic nie pojawia się na ekranie) – trafia tylko do pamięci na czas odszyfrowania klucza.
 */
let rl: Interface | undefined;
let lines: AsyncIterator<string>;
let muted = false;
let closed = false;

function input(): Interface {
  if (!rl) {
    rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "karty> " });
    rl.on("SIGINT", () => rl?.close());
    rl.on("close", () => (closed = true));
    const output = rl as unknown as { _writeToOutput(text: string): void };
    const write = output._writeToOutput.bind(rl);
    output._writeToOutput = (text) => {
      if (!muted) write(text);
    };
    lines = rl[Symbol.asyncIterator]();
  }
  return rl;
}

async function readLine(): Promise<string | null> {
  input();
  const { value, done } = await lines.next();
  return done ? null : value;
}

async function askPassword(prompt: string): Promise<string> {
  input();
  process.stdout.write(prompt);
  muted = true;
  try {
    const password = await readLine();
    if (password === null) throw new Error("Nie podano hasła");
    return password;
  } finally {
    muted = false;
    process.stdout.write("\n");
  }
}

/** Odblokowuje portfel użytkownika jego hasłem: klucz istnieje tylko w pamięci, na czas podpisu. */
async function unlock(name: UserName): Promise<Wallet> {
  const keystore = loadKeystore(name);
  const password = await askPassword(`  Hasło ${name} (portfel ${keystorePath(name)}): `);
  const wallet = userWallet(await decryptKey(keystore, password));
  console.log(`  portfel ${name} odblokowany – podpis kluczem ${name}`);
  return wallet;
}

async function newPassword(name: UserName): Promise<string> {
  const password = await askPassword(`  Nowe hasło ${name}: `);
  if (password.length === 0) throw new Error("Hasło nie może być puste");
  if ((await askPassword("  Powtórz hasło: ")) !== password) throw new Error("Hasła się różnią");
  return password;
}

const cliArgs = process.argv.slice(2);
if (cliArgs.length > 0) {
  const ok = await runSafely(cliArgs);
  rl?.close();
  process.exitCode = ok ? 0 : 1;
} else {
  await interactive();
}

async function interactive() {
  console.log(`${USAGE}\n`);
  input().prompt();
  for (let line = await readLine(); line !== null; line = await readLine()) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens[0] === "exit" || tokens[0] === "quit") break;
    if (tokens.length > 0) {
      await runSafely(tokens);
      console.log();
    }
    if (!closed) input().prompt();
  }
  rl?.close();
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
    options: {
      value: { type: "string", default: "100" },
      unsigned: { type: "boolean", default: false },
      nonce: { type: "string" },
    },
  });
  const [command, ...rest] = positionals;

  switch (command) {
    case "issue": {
      const [label, recipient] = args(command, rest, 2);
      if (allLabels()[label]) throw new Error(`Etykieta ${label} jest już zajęta`);
      const uuid = newUuid();
      console.log(`ISSUE ${label}: deployer wydaje kartę dla ${user(recipient)} (wartość ${values.value} PLN)`);
      console.log(`  uuid: ${uuid}`);
      const result = await issue(uuid, user(recipient), BigInt(values.value));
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
      console.log(`TRANSFER ${card}: ${user(from)} -> ${user(to)}, podpis portfelem ${from}`);
      const file = await signTransfer(await unlock(user(from)), user(from), uuid, user(to), card);
      const op = await describeSigned(file);
      saveLastOp(file);
      await report(await sendSigned(op), uuid);
      break;
    }
    case "sign": {
      const [kind, card, from, to] = args(command, rest, 4);
      if (kind !== "transfer") throw new Error("Obsługiwane: sign transfer <karta> <od> <do> [--nonce N]");
      const uuid = resolveCard(card);
      const nonce = values.nonce === undefined ? undefined : Number(values.nonce);
      if (nonce !== undefined && !Number.isSafeInteger(nonce)) throw new Error("--nonce musi być liczbą");
      console.log(`SIGN ${card}: ${user(from)} -> ${user(to)}, podpis portfelem ${from}, bez wysyłania`);
      const file = await signTransfer(await unlock(user(from)), user(from), uuid, user(to), card, nonce);
      await describeSigned(file);
      console.log(`  nic nie zostało wysłane – wyślij: send ${file}`);
      break;
    }
    case "redeem": {
      const [card, by] = args(command, rest, 2);
      const uuid = resolveCard(card);
      console.log(`REDEEM ${card}: ${user(by)} wykorzystuje kartę, podpis portfelem ${by}`);
      await report(await redeem(await unlock(user(by)), uuid), uuid);
      break;
    }
    case "wallet": {
      await walletCommand(rest);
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
    case "compare": {
      const [card] = args(command, rest, 1);
      const uuid = resolveCard(card);
      console.log(`COMPARE ${card}: stan odczytany osobno przez każde RPC (niezależne źródła, R11)\n`);
      const answers: string[] = [];
      for (const [i, client] of rpcClients.entries()) {
        console.log(rpcLabel(i));
        if (!isRpcEnabled(i)) {
          console.log(`  ODŁĄCZONE (rpc on ${i + 1})\n`);
          continue;
        }
        try {
          const { blockNumber, card: state } = await getCardVia(client, uuid);
          console.log(`  blok:       ${blockNumber}`);
          if (state) {
            console.log(`  właściciel: ${state.ownerName}${state.ownerName === state.owner ? "" : ` (${state.owner})`}`);
            console.log(`  status:     ${state.status}\n`);
            answers.push(`${state.owner} ${state.status}`);
          } else {
            console.log("  karta nie istnieje\n");
            answers.push("brak karty");
          }
        } catch (err) {
          console.log(`  NIEDOSTĘPNE: ${err instanceof Error ? err.message.split("\n")[0] : err}\n`);
        }
      }
      if (answers.length < 2) {
        console.log(`REJECTED  odpowiedziało ${answers.length} źródło – za mało do porównania (potrzebne co najmniej dwa)`);
      } else if (new Set(answers).size === 1) {
        console.log(`SUCCESS  ZGODNE – ${answers.length} niezależne źródła wskazują ten sam stan`);
      } else {
        console.log("REJECTED  NIEZGODNE – źródła wskazują różny stan");
      }
      break;
    }
    case "rpc": {
      const [action, number] = args(command, rest, 0, 2);
      if (action !== undefined) {
        const index = Number(number) - 1;
        if ((action !== "on" && action !== "off") || !(index >= 0 && index < rpcUrls.length))
          throw new Error(`Obsługiwane: rpc | rpc off <1|2> | rpc on <1|2>`);
        const on = action === "on";
        if (!on && rpcUrls.every((_, i) => i === index || !isRpcEnabled(i)))
          throw new Error("Nie można odłączyć wszystkich RPC – aplikacja nie miałaby żadnego punktu dostępu");
        setRpcEnabled(index, on);
        console.log(`${rpcLabel(index)} ${on ? "PODŁĄCZONE – aplikacja znów może z niego korzystać" : "ODŁĄCZONE – aplikacja nie wysyła do niego żadnych zapytań"}\n`);
      }
      for (const [i, client] of rpcClients.entries()) {
        let state = "ODŁĄCZONE";
        if (isRpcEnabled(i)) {
          try {
            state = `OK, blok ${await client.getBlockNumber({ cacheTime: 0 })}`;
          } catch (err) {
            state = `NIEDOSTĘPNE: ${err instanceof Error ? err.message.split("\n")[0] : err}`;
          }
        }
        console.log(`${rpcLabel(i).padEnd(48)} ${state}`);
      }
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
    case "send":
    case "replay": {
      const [file = lastOpFile()] = args(command, rest, command === "send" ? 1 : 0, 1);
      const op = loadOp(file);
      if (op.kontrakt.toLowerCase() !== giftCardsAddress().toLowerCase())
        throw new Error(`Operacja ${file} jest podpisana dla innego kontraktu (${op.kontrakt}) – podpisz ją ponownie`);
      const what = command === "send" ? "wysłanie podpisanej operacji" : "te same bajty i ten sam podpis, bez nowego podpisywania";
      console.log(`${command.toUpperCase()} ${file}: ${op.opis} – ${what}`);
      console.log(`  nonce: ${op.nonce}, hash: ${op.hash}`);
      saveLastOp(file);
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

/** Wypisuje zapisaną podpisaną operację i adres odzyskany z jej podpisu. */
async function describeSigned(file: string) {
  const op = loadOp(file);
  const { signerName } = await inspectOp(op);
  console.log(`  zapisano operację z podpisem: ${file} (nonce ${op.nonce})`);
  console.log(`  podpisane przez: ${signerName}  <- adres odzyskany z podpisu`);
  return op;
}

/** wallet list | create <użytkownik> | import <użytkownik> <plik.key> */
async function walletCommand(rest: string[]) {
  const [sub, ...params] = rest;
  switch (sub) {
    case "list": {
      args("wallet list", params, 0);
      for (const name of USERS) {
        const address = hasKeystore(name) ? `0x${loadKeystore(name).address}` : "brak portfela";
        console.log(`${name.padEnd(8)} ${address}  ${keystorePath(name)}`);
      }
      break;
    }
    case "create": {
      const [name] = args("wallet create", params, 1);
      if (hasKeystore(user(name))) throw new Error(`Portfel ${keystorePath(user(name))} już istnieje`);
      console.log(`WALLET CREATE ${name}: nowy klucz zaszyfrowany hasłem ${name}`);
      const password = await newPassword(user(name));
      await storeKey(user(name), generatePrivateKey(), password);
      console.log("  Zasil ten adres testowym ETH z kranu (faucet), żeby mógł płacić za gas.");
      break;
    }
    case "import": {
      const [name, file] = args("wallet import", params, 2);
      if (hasKeystore(user(name))) throw new Error(`Portfel ${keystorePath(user(name))} już istnieje`);
      if (!existsSync(file)) throw new Error(`Nie ma pliku ${file}`);
      const key = readFileSync(file, "utf8").trim() as Hex;
      if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${file} nie zawiera klucza prywatnego 0x…`);
      console.log(`WALLET IMPORT ${name}: klucz z ${file} zostanie zaszyfrowany hasłem ${name}`);
      const password = await newPassword(user(name));
      await storeKey(user(name), key, password);
      unlinkSync(file);
      console.log(`  Usunięto jawny klucz ${file} – od teraz klucz ${name} jest tylko w zaszyfrowanym portfelu.`);
      break;
    }
    default:
      throw new Error("Obsługiwane: wallet list | wallet create <użytkownik> | wallet import <użytkownik> <plik.key>");
  }
}

/** Szyfruje klucz, sprawdza odszyfrowanie i zapisuje portfel poza projektem + publiczny adres. */
async function storeKey(name: UserName, key: Hex, password: string) {
  const keystore = await encryptKey(key, password);
  if ((await decryptKey(keystore, password)) !== key) throw new Error("Błąd szyfrowania – portfel nie został zapisany");
  const file = saveKeystore(name, keystore);
  saveUserAddress(name, `0x${keystore.address}`);
  console.log(`  zapisano zaszyfrowany portfel: ${file}`);
  console.log(`  adres ${name}: 0x${keystore.address}`);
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
