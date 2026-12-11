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
  compare <karta> --finalized [--wait]          stan w bloku finalnym + hash bloku; --wait czeka na finalizację (T14)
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

{
  let contract: string;
  try {
    contract = giftCardsAddress();
  } catch {
    contract = "brak (jeszcze nie wdrożony – npm run deploy); działają polecenia wallet";
  }
  console.log(`Sieć: ${chain.name}, kontrakt: ${contract}\n`);
}

let rl: Interface | undefined;
let lines: AsyncIterator<string>;
let muted = false;
let closed = false;

const WAIT_LIMIT_MS = 30 * 60_000;
const CHECK_EVERY_S = 15;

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

async function finalizedPerSource(sources: { client: (typeof rpcClients)[number] }[]): Promise<(bigint | null)[]> {
  return Promise.all(
    sources.map(({ client }) =>
      client.getBlock({ blockTag: "finalized" }).then(
        (b) => b.number,
        () => null,
      ),
    ),
  );
}

function providerName(index: number): string {
  const host = new URL(rpcUrls[index]).host;
  const known: [string, string][] = [["publicnode", "PublicNode"], ["alchemy", "Alchemy"], ["infura", "Infura"], ["quiknode", "QuickNode"]];
  return known.find(([key]) => host.includes(key))?.[1] ?? host;
}

function shortHash(hash: string): string {
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

function capitalize(name: string): string {
  return name.startsWith("0x") ? name : name.charAt(0).toUpperCase() + name.slice(1);
}

function mmss(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function table(rows: string[][]): string[] {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  return rows.map((r) => r.map((cell, c) => (c === r.length - 1 ? cell : cell.padEnd(widths[c]))).join("   "));
}

function onInterrupt(handler: () => void): () => void {
  const saved = rl?.listeners("SIGINT") ?? [];
  rl?.removeAllListeners("SIGINT");
  rl?.on("SIGINT", handler);
  process.on("SIGINT", handler);
  return () => {
    process.off("SIGINT", handler);
    rl?.removeAllListeners("SIGINT");
    for (const listener of saved) rl?.on("SIGINT", listener as () => void);
  };
}

async function compareFinalized(card: string, uuid: Hex, wait: boolean) {
  const sources = rpcClients.flatMap((client, i) => (isRpcEnabled(i) ? [{ client, i }] : []));
  if (sources.length < 2) throw new Error("Potrzebne oba RPC (rpc on 1, rpc on 2)");

  const history = await getHistory(uuid);
  const last = history.at(-1);
  if (!last) throw new Error(`${card} nie ma żadnych operacji`);
  const tx = await sources[0].client.getTransaction({ hash: last.txHash });
  const operation =
    last.type === "TRANSFER" ? `${capitalize(last.from)} → ${capitalize(last.to ?? "")}` : `${last.type} (${capitalize(last.from)})`;
  const operationInfo = (label: string) => [
    `${label}: ${operation}`,
    `Transakcja: ${shortHash(last.txHash)}`,
    `Blok transakcji: ${last.blockNumber}`,
  ];

  const start = Date.now();
  let finals = await finalizedPerSource(sources);
  const isFinal = (f: bigint | null) => f !== null && f >= last.blockNumber;

  const waitingView = (nextIn: number | null): string[] => [
    ...table([
      ["Źródło", "Ostatni blok finalny", "Finalizacja transakcji"],
      ...sources.map(({ i }, k) => [
        providerName(i),
        finals[k] === null ? "—" : String(finals[k]),
        finals[k] === null ? "BRAK ODPOWIEDZI" : isFinal(finals[k]) ? "SFINALIZOWANA" : "OCZEKIWANIE",
      ]),
    ]),
    "",
    "OCZEKIWANIE — transakcja jest w bloku, ale nie jest jeszcze",
    "sfinalizowana przez oba źródła.",
    "",
    ...(nextIn === null
      ? [`Uruchom ponownie za kilka minut albo poczekaj: compare ${card} --finalized --wait`]
      : [
          `Czas oczekiwania: ${mmss(Date.now() - start)} / ${mmss(WAIT_LIMIT_MS)}`,
          `Kolejne sprawdzenie za ${nextIn} s. Ctrl+C przerywa oczekiwanie.`,
        ]),
  ];

  if (!finals.every(isFinal)) {
    console.log(`T14 — Finalizacja ${card}\n`);
    for (const line of operationInfo("Zatwierdzona operacja")) console.log(line);
    console.log();
    if (!wait) {
      for (const line of waitingView(null)) console.log(line);
      return;
    }
    // W terminalu widok jest odświeżany w miejscu; bez terminala (np. przekierowanie) – dopisywany co sprawdzenie.
    const tty = process.stdout.isTTY === true;
    let drawn = 0;
    const draw = (nextIn: number) => {
      if (!tty && nextIn !== CHECK_EVERY_S) return;
      if (tty && drawn > 0) process.stdout.write(`\x1b[${drawn}A\x1b[0J`);
      const lines = waitingView(nextIn);
      process.stdout.write(lines.join("\n") + "\n" + (tty ? "" : "\n"));
      drawn = lines.length;
    };
    let interrupted = false;
    const restore = onInterrupt(() => (interrupted = true));
    try {
      while (!finals.every(isFinal)) {
        if (Date.now() - start > WAIT_LIMIT_MS) {
          console.log(`\nBrak finalizacji w ciągu ${mmss(WAIT_LIMIT_MS)} – sprawdź później: compare ${card} --finalized`);
          return;
        }
        for (let s = CHECK_EVERY_S; s > 0 && !interrupted; s--) {
          draw(s);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (interrupted) {
          console.log(`\nPrzerwano oczekiwanie po ${mmss(Date.now() - start)} – sprawdź później: compare ${card} --finalized`);
          return;
        }
        finals = await finalizedPerSource(sources);
      }
    } finally {
      restore();
    }
    if (tty && drawn > 0) process.stdout.write(`\x1b[${drawn}A\x1b[0J`);
  }

  // Wspólny blok finalny (niższy z dwóch) – oba RPC na pewno go mają i obejmuje już operację.
  const common = (finals as bigint[]).reduce((a, b) => (b < a ? b : a));
  const readings = await Promise.all(
    sources.map(async ({ client, i }) => {
      const [block, { card: state }] = await Promise.all([client.getBlock({ blockNumber: common }), getCardVia(client, uuid, common)]);
      return { i, hash: block.hash, state };
    }),
  );
  const agree = new Set(readings.map((r) => `${r.hash} ${r.state?.owner} ${r.state?.status}`)).size === 1;
  const sameSender = history.filter((e) => e.type === "TRANSFER" && e.from === last.from).length;
  const nonceUsed = (await sources[0].client.getTransactionCount({ address: tx.from, blockNumber: common })) > tx.nonce;
  const conflict = last.type === "TRANSFER" && sameSender === 1;

  const rows = table([
    ["Źródło", "Finalizacja", "Właściciel", "Status", ...(agree ? [] : ["Hash bloku"])],
    ...readings.map((r) => [
      providerName(r.i),
      "SFINALIZOWANA",
      r.state ? capitalize(r.state.ownerName) : "brak karty",
      r.state?.status ?? "—",
      ...(agree ? [] : [shortHash(r.hash)]),
    ]),
  ]);

  if (!agree) {
    console.log("REJECTED — T14 FAIL");
    console.log("Źródła podają różny hash bloku finalnego albo różny stan karty.\n");
    for (const line of rows) console.log(line);
    return;
  }

  const owner = readings[0].state;
  console.log("SUCCESS — T14 PASS");
  console.log(conflict ? `Konflikt ${card} ma jeden sfinalizowany wynik.\n` : `Stan ${card} jest sfinalizowany i zgodny w obu źródłach.\n`);
  for (const line of operationInfo(conflict ? "Zwycięska operacja" : "Ostatnia operacja")) console.log(line);
  console.log();
  for (const line of rows) console.log(line);
  console.log();
  console.log(`Wspólny blok finalny: ${common}`);
  console.log(`Hash bloku: ${shortHash(readings[0].hash)} — zgodny w obu źródłach\n`);
  console.log(`✓ ${conflict ? "Zwycięska transakcja" : "Transakcja"} wykonana poprawnie i sfinalizowana.`);
  console.log(`✓ Oba źródła potwierdzają tego samego właściciela (${capitalize(owner?.ownerName ?? "?")}) i status (${owner?.status ?? "?"}).`);
  if (conflict && nonceUsed)
    console.log(`✓ Druga transakcja nie została zatwierdzona; nonce ${tx.nonce} ${capitalize(last.from)} jest zużyty.`);
  console.log();
  if (wait) console.log(`Czas oczekiwania: ${mmss(Date.now() - start)}`);
  console.log(`Transakcja: ${txUrl(last.txHash)}`);
  console.log(`Blok finalny: https://sepolia.etherscan.io/block/${common}`);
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
      wait: { type: "boolean", default: false },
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
        await compareFinalized(card, uuid, values.wait);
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
