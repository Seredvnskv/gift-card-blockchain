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
import { nameOf, saveUserAddress } from "./users.ts";
import { allLabels, labelOf, newUuid, resolveCard, saveLabel } from "./labels.ts";
import { inspectOp, lastOpFile, loadOp, saveLastOp, sendSigned, sendUnsigned, signTransfer } from "./signed.ts";
import { broadcast, checkPair, findWinner, rpcError } from "./conflict.ts";

const USAGE = `Polecenia:
  issue <etykieta> <odbiorca> [--value <PLN>]   wydanie nowej karty (podpisuje deployer)
  transfer <karta> <od> <do>                    hasło <od> → podpis jego portfelem, zapis do ops/ i wysłanie
  transfer <karta> <od> <do> --unsigned         próba transferu bez podpisu <od>
  redeem <karta> <użytkownik>                   hasło użytkownika → wykorzystanie karty
  sign transfer <karta> <od> <do> [--nonce N]   hasło <od> → podpis do ops/, bez wysyłania
  send <plik>                                   wysłanie podpisanej operacji z pliku
  conflict <plik-T1> <plik-T2>                  T1 przez RPC 1 i T2 przez RPC 2 równocześnie, wygrywa jedna (T13)
  show <karta>                                  stan karty
  list                                          wszystkie etykiety i stan kart
  history <karta>                               chronologiczna historia operacji karty (z blockchaina)
  compare <karta>                               stan karty osobno z RPC 1 i RPC 2 + porównanie (T11)
  compare <karta> --finalized                   to samo w bloku finalnym + hash bloku (T14)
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

async function compareFinalized(card: string, uuid: Hex) {
  console.log(`COMPARE ${card} (finalized): stan w bloku finalnym, osobno z każdego RPC (T14)\n`);
  const sources = rpcClients.flatMap((client, i) => (isRpcEnabled(i) ? [{ client, i }] : []));
  if (sources.length < 2) throw new Error("Potrzebne oba RPC (rpc on 1, rpc on 2)");

  const finals = await Promise.all(sources.map(({ client }) => client.getBlock({ blockTag: "finalized" })));
  const heads = await Promise.all(sources.map(({ client }) => client.getBlockNumber({ cacheTime: 0 })));
  const common = finals.reduce((min, b) => (b.number < min ? b.number : min), finals[0].number);

  const answers: string[] = [];
  for (const [k, { client, i }] of sources.entries()) {
    const block = await client.getBlock({ blockNumber: common });
    const { card: state } = await getCardVia(client, uuid, common);
    console.log(rpcLabel(i));
    console.log(`  najnowszy blok:  ${heads[k]}  (finalized: ${finals[k].number})`);
    console.log(`  blok finalny:    ${common}`);
    console.log(`  hash bloku:      ${block.hash}`);
    console.log(`  właściciel:      ${state ? state.ownerName : "karta jeszcze nie istnieje w bloku finalnym"}`);
    if (state) console.log(`  status:          ${state.status}`);
    console.log();
    answers.push(`${block.hash} ${state ? `${state.owner} ${state.status}` : "brak"}`);
  }

  const history = await getHistory(uuid);
  const last = history.at(-1);
  if (last && last.blockNumber > common) {
    // Blok finalny rośnie skokami o 32 bloki (1 epoka ≈ 6,4 min), więc podajemy przedział czasu.
    const jumps = Math.ceil(Number(last.blockNumber - common) / 32);
    const ago = Math.floor((Date.now() - last.timestamp.getTime()) / 60_000);
    const from = Math.max(1, Math.floor((jumps - 1) * 6.4));
    const to = Math.ceil(jumps * 6.4);
    console.log(
      `NIESFINALIZOWANE  ostatnia operacja ${card} (${last.type}) w bloku ${last.blockNumber} (${ago} min temu), blok finalny: ${common}.\n` +
        `                  Do finalizacji zostało ok. ${from}–${to} min – uruchom ponownie później.`,
    );
    return;
  }
  if (new Set(answers).size !== 1) {
    console.log("REJECTED  NIEZGODNE – źródła wskazują różny blok finalny lub różny stan");
    return;
  }
  const state = await getCardVia(sources[0].client, uuid, common);
  console.log(
    `SUCCESS  ZGODNE (finalized) – oba RPC: blok finalny ${common}, ten sam hash, ` +
      `właściciel ${state.card?.ownerName ?? "?"}, ${state.card?.status ?? "?"}`,
  );
  if (last) console.log(`          ostatnia operacja (${last.type}) w bloku ${last.blockNumber} jest sfinalizowana: ${txUrl(last.txHash)}`);
}

async function runCommand(tokens: string[]) {
  const { positionals, values } = parseArgs({
    args: tokens,
    allowPositionals: true,
    options: {
      value: { type: "string", default: "100" },
      unsigned: { type: "boolean", default: false },
      nonce: { type: "string" },
      finalized: { type: "boolean", default: false },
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
      if (nonce !== undefined && (!Number.isSafeInteger(nonce) || nonce < 0)) throw new Error("--nonce musi być nieujemną liczbą całkowitą");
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
      if (values.finalized) {
        await compareFinalized(card, uuid);
        break;
      }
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
    case "conflict": {
      const [first, second] = args(command, rest, 2);
      if (!isRpcEnabled(0) || !isRpcEnabled(1)) throw new Error("T13 wymaga obu RPC (rpc on 1, rpc on 2)");
      const ops = [loadOp(first), loadOp(second)] as const;
      const { signer, nonce, uuid } = await checkPair(ops);
      const card = labelOf(uuid) ?? uuid;
      // Przed wysłaniem: obie operacje muszą wychodzić z tego samego, poprawnego stanu (karta Alice, ACTIVE).
      const before = await getCard(uuid);
      if (!before || before.owner.toLowerCase() !== signer.toLowerCase() || before.status !== "ACTIVE")
        throw new Error(
          `${card} ${before ? `należy do ${before.ownerName} (${before.status})` : "nie istnieje"}, a nie do ${nameOf(signer)} – ` +
            `nic nie wysłano. Do T13 wydaj nową kartę (issue A5 ${nameOf(signer)}) i podpisz dwie nowe operacje`,
        );
      console.log(`Stan początkowy: ${card} należy do ${before.ownerName}, ACTIVE`);
      console.log(`CONFLICT: dwie operacje ${nameOf(signer)} z tym samym nonce ${nonce}, wysyłane równocześnie`);
      ops.forEach((op, i) => console.log(`  T${i + 1}: ${op.opis} → ${rpcLabel(i)}`));
      const clients = [rpcClients[0], rpcClients[1]] as const;
      const sent = await broadcast(clients, ops);
      sent.forEach((r, i) =>
        console.log(`  T${i + 1}: ${r.status === "fulfilled" ? "przyjęta przez RPC" : `odrzucona przez RPC – ${rpcError(r.reason)}`}`),
      );
      if (sent.every((r) => r.status === "rejected"))
        throw new Error("Oba RPC odrzuciły obie operacje (np. nonce już zużyty) – podpisz dwie nowe operacje");
      console.log("  czekam, aż jedna z nich trafi do bloku i oba RPC to potwierdzą…");
      const deadline = Date.now() + 3 * 60_000;
      let result = await findWinner(clients, ops, signer, nonce);
      while (!result && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        result = await findWinner(clients, ops, signer, nonce);
      }
      if (!result) throw new Error(`Żadna operacja nie trafiła do bloku w ciągu 3 minut – sprawdź później: history ${card}`);
      const { winner, loser, receipt } = result;
      const won = ops[winner];
      console.log(`\nT${winner + 1}: w bloku ${receipt.blockNumber} (oba RPC zgodne)  ${txUrl(won.hash)}`);
      console.log(`T${loser + 1}: NIEWAŻNA – nonce ${nonce} został zużyty przez T${winner + 1}, nie trafi do żadnego bloku`);
      if (receipt.status !== "success") {
        console.log(`REJECTED  T${winner + 1} trafiła do bloku, ale kontrakt ją odrzucił – sprawdź: history ${card}`);
        break;
      }
      printCard(await getCardAfter(won.uuid, receipt.blockNumber));
      console.log(`SUCCESS  dokładnie jedna operacja w stanie kanonicznym – rozstrzygnęła sieć (nonce), bez udziału administratora`);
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

async function describeSigned(file: string) {
  const op = loadOp(file);
  const { signerName } = await inspectOp(op);
  console.log(`  zapisano operację z podpisem: ${file} (nonce ${op.nonce})`);
  console.log(`  podpisane przez: ${signerName}  <- adres odzyskany z podpisu`);
  return op;
}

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
