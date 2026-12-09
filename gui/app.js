import { Contract, ContractFactory, FetchRequest, formatEther, formatUnits, getAddress, id, isAddress, isError, isHexString, JsonRpcProvider, recoverAddress, Transaction, Wallet } from "/ethers.js";

const $ = (name) => document.getElementById(name);
const labels = { alice: "Alice", bob: "Bob", charlie: "Charlie" };
const encryptedWallets = new Map();
const unlockedWallets = new Map();
const walletRows = new Map();
let config, provider, contractAddress = "", busy = false, hasTransactionProof = false, broadcastHash = null, savedTransfer = null;
const actionButtons = ["issue", "read", "transfer", "redeem", "unsigned", "wrong-signature", "replay", "lock-wallets", "deploy", "use-contract", "load-contract", "refresh-wallets"];

function reportMessage(text, status = "INFO") {
  resultRow("KONFIGURACJA")(status, text);
  if (status === "FAILED") $("results").scrollIntoView({ block: "center", behavior: "smooth" });
}
function setBusy(value) {
  busy = value;
  for (const name of actionButtons) $(name).disabled = value;
  $("replay").disabled = value || !savedTransfer;
  for (const name of ["actor", "issue-recipient", "transfer-recipient", "unsigned-recipient", "wrong-recipient", "card-id", "contract", "value", "password"]) $(name).disabled = value;
}
function cardUuid() {
  const text = $("card-id").value.trim();
  if (!text) throw new Error("Wpisz identyfikator karty.");
  return isHexString(text, 32) ? text : id(text);
}
function contract(runner = provider) {
  if (!isAddress(contractAddress)) throw new Error("Najpierw podaj adres kontraktu lub wdróż pusty kontrakt.");
  return new Contract(contractAddress, config.abi, runner);
}
function renderUsers() {
  for (const field of ["actor", "issue-recipient", "transfer-recipient", "unsigned-recipient", "wrong-recipient"]) {
    const selected = $(field).value;
    $(field).replaceChildren(...config.users.map((user) => {
      const option = document.createElement("option");
      option.value = user.name; option.textContent = labels[user.name]; return option;
    }));
    if (selected) $(field).value = selected;
  }
}
function showActor() {
  const name = $("actor").value;
  const user = config.users.find((item) => item.name === name);
  const unlocked = unlockedWallets.has(name);
  $("actor-address").textContent = user.address ?? "Brak portfela w folderze wallets.";
  $("wallet-status").textContent = unlocked ? `Portfel ${labels[name]} odblokowany na czas tej sesji.`
    : encryptedWallets.has(name) ? `Portfel ${labels[name]} wczytany automatycznie. Wpisz hasło przed pierwszą operacją.`
    : user.error ?? "Brak pliku portfela. Uruchom npm.cmd run setup:wallets i ponownie uruchom GUI.";
  $("password-label").hidden = unlocked;
  $("password").value = config.mode === "demo" ? "demo" : "";
  $("key-storage").textContent = config.mode === "demo" ? "Tymczasowy portfel lokalnego demo." : `wallets/${name}-wallet.json`;
  try {
    const crypto = JSON.parse(encryptedWallets.get(name)).crypto;
    $("key-encryption").textContent = `Szyfrowanie: ${crypto.cipher}. Wyprowadzanie klucza z hasła: ${crypto.kdf}. ${unlocked ? "Odblokowany klucz jest wyłącznie w pamięci tej strony." : "Portfel pozostaje zaszyfrowany."}`;
  } catch { $("key-encryption").textContent = "Brak poprawnego pliku zaszyfrowanego portfela."; }
  for (const [userName, { row }] of walletRows) row.classList.toggle("selected", userName === name);
}
function renderWallets() {
  $("wallet-balances").replaceChildren();
  walletRows.clear();
  for (const user of config.users) {
    const row = document.createElement("div"); row.className = "wallet-row";
    const heading = document.createElement("div"); heading.className = "wallet-heading";
    const name = document.createElement("strong"); name.textContent = labels[user.name];
    const balance = document.createElement("span"); balance.className = "wallet-balance";
    balance.textContent = user.address ? "Wczytywanie…" : "Brak portfela";
    const address = document.createElement("div"); address.className = "address";
    address.textContent = user.address ?? "Utwórz portfel poleceniem npm.cmd run setup:wallets.";
    heading.append(name, balance); row.append(heading, address);
    $("wallet-balances").append(row); walletRows.set(user.name, { row, balance });
  }
}
async function refreshWallets(minimumBlock = 0) {
  $("balances-note").textContent = "Odświeżanie sald…";
  for (const user of config.users) if (user.address) walletRows.get(user.name).balance.textContent = "Wczytywanie…";
  try {
    const block = Math.max(await provider.getBlockNumber(), minimumBlock);
    let failed = false;
    await Promise.all(config.users.map(async (user) => {
      if (!user.address) return;
      const { balance } = walletRows.get(user.name);
      try { balance.textContent = `${formatEther(await provider.getBalance(user.address, block))} ETH`; }
      catch { failed = true; balance.textContent = "Odczyt niedostępny"; }
    }));
    $("balances-note").textContent = failed ? "Nie udało się odczytać części sald. Spróbuj ponownie."
      : `Stan z bloku ${block}`;
  } catch {
    for (const user of config.users) if (user.address) walletRows.get(user.name).balance.textContent = "Odczyt niedostępny";
    $("balances-note").textContent = "Nie udało się odświeżyć sald. Sprawdź połączenie RPC.";
  }
}
function showCostState(update, state, message, free = false) {
  $("cost-status").textContent = state;
  $("cost-status").className = `badge ${free ? "success" : "pending"}`;
  const user = config.users.find((item) => item.name === $("actor").value);
  $("cost-payer").textContent = free ? "Brak opłaty" : `${labels[user.name]} (${user.address ?? "brak adresu"})`;
  $("cost-gas").textContent = "—"; $("cost-price").textContent = "—";
  $("cost-fee").textContent = free ? "0 ETH" : "Nieustalona";
  $("cost-note").textContent = message;
  update.cost(free ? `Koszt: 0 ETH. ${message}` : `Koszt: nieustalony. ${message}`);
}
function showReceiptCost(update, receipt) {
  const fee = receipt.fee ?? receipt.gasUsed * receipt.gasPrice;
  const price = `${formatUnits(receipt.gasPrice, "gwei")} gwei`;
  const used = receipt.gasUsed.toLocaleString("pl-PL");
  const payer = config.users.find((user) => user.address?.toLowerCase() === receipt.from.toLowerCase());
  $("cost-status").textContent = "Potwierdzony"; $("cost-status").className = "badge success";
  $("cost-payer").textContent = `${payer ? labels[payer.name] + " · " : ""}${receipt.from}`;
  $("cost-gas").textContent = used; $("cost-price").textContent = price;
  $("cost-fee").textContent = `${formatEther(fee)} ETH`;
  $("cost-note").textContent = `Faktyczna opłata = zużyty gas × efektywna cena gas, na podstawie potwierdzenia z bloku ${receipt.blockNumber}. Opłata jest pobierana również przy odrzuceniu wykonania w bloku.`;
  update.cost(`Koszt: ${formatEther(fee)} ETH · zużyty gas: ${used} · cena gas: ${price}.`);
}
async function signer() {
  const name = $("actor").value;
  if (unlockedWallets.has(name)) return unlockedWallets.get(name);
  const json = encryptedWallets.get(name);
  if (!json) throw new Error(`Brak portfela ${labels[name]} w folderze wallets. Uruchom npm.cmd run setup:wallets i ponownie uruchom GUI.`);
  const password = $("password").value;
  if (!password) throw new Error("Wpisz hasło portfela.");
  let wallet;
  try { wallet = await Wallet.fromEncryptedJson(json, password); }
  catch { throw new Error("Nieprawidłowe hasło lub plik portfela."); }
  finally { $("password").value = ""; }
  const user = config.users.find((item) => item.name === name);
  if (user.address && wallet.address !== getAddress(user.address)) throw new Error("Plik portfela nie należy do wybranego użytkownika.");
  user.address = wallet.address;
  const connected = wallet.connect(provider);
  unlockedWallets.set(name, connected);
  showActor();
  return connected;
}
function recipient(field = "transfer-recipient") {
  const user = config.users.find((item) => item.name === $(field).value);
  if (!user.address) throw new Error(`Brak adresu ${labels[user.name]}. Utwórz portfele poleceniem npm.cmd run setup:wallets i ponownie uruchom GUI.`);
  return user.address;
}
function clearState(message) {
  for (const name of ["state-id", "state-uuid", "state-owner", "state-address", "state-value"]) $(name).textContent = "—";
  $("card-status").textContent = "Brak odczytu"; $("card-status").className = "badge";
  $("state-note").textContent = message;
}
function resetComparison() {
  $("comparison-before").textContent = "—"; $("comparison-after").textContent = "—";
}
function describeCard(card) {
  const owner = config.users.find((user) => user.address?.toLowerCase() === card.owner.toLowerCase());
  return `${owner ? labels[owner.name] + " · " : ""}${card.owner}\n${card.status === 0n ? "ACTIVE" : "REDEEMED"} · ${card.value} PLN`;
}
function showComparison(before, after) {
  $("comparison-before").textContent = describeCard(before);
  $("comparison-after").textContent = describeCard(after);
}
function sameCard(before, after) {
  return ["uuid", "owner", "status", "value"].every((field) => before[field] === after[field]);
}
function renderReplay() {
  $("replay").disabled = busy || !savedTransfer;
  $("replay-raw").value = savedTransfer?.raw ?? "";
  $("replay-summary").textContent = savedTransfer
    ? `${savedTransfer.label} · ${savedTransfer.status}\nKontrakt: ${savedTransfer.contract}\nPodpisujący: ${savedTransfer.from}\nNonce: ${savedTransfer.nonce}\nHash: ${savedTransfer.hash}`
    : "Nie zachowano jeszcze transferu.";
}
async function readState() {
  const uuid = cardUuid();
  try {
    const card = await contract().getCard(uuid);
    const owner = config.users.find((user) => user.address?.toLowerCase() === card.owner.toLowerCase());
    $("state-id").textContent = $("card-id").value.trim();
    $("state-uuid").textContent = card.uuid;
    $("state-owner").textContent = owner ? labels[owner.name] : "Inny adres";
    $("state-address").textContent = card.owner;
    $("state-value").textContent = `${card.value} PLN`;
    $("card-status").textContent = card.status === 0n ? "ACTIVE" : "REDEEMED";
    $("card-status").className = `badge ${card.status === 0n ? "success" : "rejected"}`;
    $("state-note").textContent = "Stan odczytany bezpośrednio z kontraktu.";
    return card;
  } catch (error) {
    clearState(explainError(error).message);
    throw error;
  }
}
function resetProof() {
  hasTransactionProof = false;
  $("signature-status").textContent = "Brak podpisu";
  $("signature-status").className = "badge";
  $("signature-note").textContent = "Oczekiwanie na przygotowanie transakcji…";
  for (const name of ["expected", "sender", "match", "chain", "nonce", "r", "s", "v"]) $("signature-" + name).textContent = "—";
  $("signature-raw").value = "";
}
function showProof(transaction, serialized, expected) {
  const signature = transaction.signature;
  const recovered = signature ? recoverAddress(transaction.unsignedHash, signature) : null;
  const matches = recovered && recovered.toLowerCase() === expected.toLowerCase();
  hasTransactionProof = true;
  $("signature-status").textContent = signature ? (matches ? "Podpis poprawny" : "Inny nadawca") : "BRAK PODPISU";
  $("signature-status").className = `badge ${matches ? "success" : "rejected"}`;
  $("signature-note").textContent = signature
    ? (matches ? "Adres nadawcy odzyskano kryptograficznie z treści transakcji i podpisu. Poprawny podpis nie zastępuje sprawdzenia właściciela przez kontrakt."
      : "Podpis jest kryptograficznie poprawny, ale pochodzi od innego użytkownika niż wymagany właściciel. Kontrakt sprawdzi jego uprawnienia.")
    : "Przygotowano transakcję bez podpisu i bez klucza prywatnego. Nie można odzyskać adresu nadawcy.";
  $("signature-expected").textContent = expected;
  $("signature-sender").textContent = recovered ?? "Brak — transakcja niepodpisana";
  $("signature-match").textContent = signature ? (matches ? "Zgodny z wybranym użytkownikiem" : "Niezgodny") : "Nie można potwierdzić nadawcy";
  $("signature-chain").textContent = String(transaction.chainId);
  $("signature-nonce").textContent = String(transaction.nonce);
  $("signature-r").textContent = signature?.r ?? "Brak";
  $("signature-s").textContent = signature?.s ?? "Brak";
  $("signature-v").textContent = signature ? String(signature.v) : "Brak";
  $("signature-raw").value = serialized;
  return matches;
}
async function signAndBroadcast(wallet, request, options = {}) {
  const populated = await wallet.populateTransaction(request);
  const serialized = await wallet.signTransaction(populated);
  const transaction = Transaction.from(serialized);
  if (transaction.from !== wallet.address) throw new Error("Nie udało się potwierdzić podpisu wybranego użytkownika.");
  showProof(transaction, serialized, options.expectedOwner ?? wallet.address);
  if (options.transfer) {
    savedTransfer = {
      raw: serialized, hash: transaction.hash, nonce: transaction.nonce, chainId: Number(transaction.chainId),
      from: transaction.from, contract: transaction.to, uuid: options.transfer.uuid,
      label: $("card-id").value.trim(), status: "Oczekiwanie na potwierdzenie",
    };
    renderReplay();
  }
  broadcastHash = transaction.hash;
  return provider.broadcastTransaction(serialized);
}
async function testUnsigned(update) {
  const user = config.users.find((item) => item.name === $("actor").value);
  if (!user.address) throw new Error("Brak adresu wybranego użytkownika. Przygotuj portfel w folderze wallets.");
  const cards = contract(), uuid = cardUuid();
  const before = await cards.getCard(uuid);
  if (before.owner.toLowerCase() !== user.address.toLowerCase() || before.status !== 0n) {
    throw new Error("Do testu bez podpisu wybierz aktualnego właściciela aktywnej karty.");
  }
  const transaction = Transaction.from({
    type: 0, chainId: config.chainId, nonce: await provider.getTransactionCount(user.address, "pending"),
    to: contractAddress, gasLimit: 150_000n, gasPrice: (await provider.getFeeData()).gasPrice ?? 1n,
    data: cards.interface.encodeFunctionData("transfer", [uuid, recipient("unsigned-recipient")]),
  });
  const raw = transaction.unsignedSerialized;
  showProof(transaction, raw, user.address);
  update("PENDING", "Wysyłanie transakcji bez podpisu do lokalnej bramki RPC…");
  const response = await fetch("/rpc", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "unsigned-test", method: "eth_sendRawTransaction", params: [raw] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("Nie udało się wykonać testu bez podpisu.");
  const reply = await response.json();
  if (reply.error?.code !== -32602 || reply.error.message !== "Brak podpisu transakcji.") {
    throw new Error("Nie uzyskano oczekiwanego odrzucenia z powodu braku podpisu. Sprawdź połączenie RPC.");
  }
  const after = await readState();
  showComparison(before, after);
  if (!sameCard(before, after)) {
    throw new Error("Stan karty zmienił się podczas testu. Powtórz test bez innych równoległych operacji.");
  }
  update("REJECTED", "Brak podpisu transakcji (RPC -32602). Odrzucono na lokalnej bramce RPC, przed wysłaniem do sieci. Potwierdzono brak zmian właściciela, statusu i wartości. Bez opłaty za gas.");
  showCostState(update, "Bez opłaty", "Próba bez podpisu została odrzucona przed wysłaniem do blockchaina.", true);
}
async function testWrongSignature(update) {
  const cards = contract(), uuid = cardUuid();
  const before = await cards.getCard(uuid);
  const wallet = await signer();
  if (before.status !== 0n || wallet.address.toLowerCase() === before.owner.toLowerCase()) {
    throw new Error("Wybierz aktywną kartę i użytkownika innego niż jej właściciel, np. Charlie dla karty Alice.");
  }
  $("comparison-before").textContent = describeCard(before);
  const to = recipient("wrong-recipient");
  // An explicit gas limit deliberately bypasses estimation, so the real signed
  // transaction reaches the chain and the contract rejects the unauthorized sender.
  const request = await cards.transfer.populateTransaction(uuid, to);
  request.gasLimit = 150_000n;
  update("PENDING", "Podpisywanie transferu cudzym kluczem i wysyłanie do sieci…");
  const transaction = await signAndBroadcast(wallet, request, { expectedOwner: before.owner });
  update("PENDING", "Oczekiwanie na odrzucenie transakcji przez kontrakt…", transaction.hash);
  let receipt;
  try { receipt = await transaction.wait(1, 120_000); }
  catch (error) {
    if (error.receipt?.hash !== transaction.hash) throw error;
    receipt = error.receipt;
  }
  try {
    if (!receipt || receipt.status !== 0) throw new Error("Nie uzyskano oczekiwanego odrzucenia podpisanego transferu.");
    let reason;
    try { await cards.connect(wallet).transfer.staticCall(uuid, to); }
    catch (error) { reason = contractErrorName(error); }
    if (reason !== "NotCardOwner") throw new Error("Nie potwierdzono odrzucenia z powodu braku uprawnień właściciela.");
    const after = await readState();
    showComparison(before, after);
    if (!sameCard(before, after)) throw new Error("Stan karty zmienił się podczas testu. Powtórz próbę bez równoległych operacji.");
    update("REJECTED", "Kontrakt odrzucił rzeczywiście podpisaną transakcję: NotCardOwner. Podpisujący nie jest właścicielem karty. Stan przed i po jest identyczny; gas został pobrany.", transaction.hash);
    showReceiptCost(update, receipt);
    return receipt;
  } catch (error) {
    if (receipt) error.receipt = receipt;
    throw error;
  }
}
async function testReplay(update) {
  if (!savedTransfer) throw new Error("Najpierw wykonaj zwykły poprawny transfer, aby zachować podpisaną transakcję.");
  const saved = savedTransfer, transaction = Transaction.from(saved.raw);
  if (saved.chainId !== config.chainId || transaction.hash !== saved.hash || !transaction.signature) {
    throw new Error("Zachowana transakcja ma nieprawidłową sieć lub treść.");
  }
  const original = await provider.getTransactionReceipt(saved.hash);
  if (original?.status !== 1) throw new Error("Najpierw poczekaj na potwierdzenie poprawnego transferu. Nie ponowiono niepotwierdzonej operacji.");
  const block = await provider.getBlock(original.blockNumber);
  if (block?.hash !== original.blockHash) throw new Error("Nie potwierdzono pierwotnej transakcji w kanonicznym bloku. Spróbuj ponownie później.");
  const cards = contract(), before = await cards.getCard(saved.uuid);
  const nonceBefore = await provider.getTransactionCount(saved.from, "latest");
  if (nonceBefore <= saved.nonce) throw new Error("Sieć nie potwierdziła wykorzystania nonce pierwotnego transferu.");
  const logsBefore = await cards.queryFilter(cards.filters.Transferred(saved.uuid), original.blockNumber, "latest");
  if (logsBefore.filter((log) => log.transactionHash === saved.hash).length !== 1) throw new Error("Nie potwierdzono pojedynczego pierwotnego transferu w historii blockchaina.");
  $("comparison-before").textContent = describeCard(before);
  showProof(transaction, saved.raw, saved.from);
  saved.status = "Pierwotny transfer potwierdzony"; renderReplay();
  update("PENDING", "Ponowne wysyłanie dokładnie tych samych bajtów i podpisu, bez użycia klucza prywatnego…", saved.hash);
  const response = await fetch("/rpc", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "replay-test", method: "eth_sendRawTransaction", params: [saved.raw] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("Nie udało się wykonać próby replay. Sprawdź RPC.");
  const reply = await response.json();
  const rejectedNonce = reply.error?.code === -32010 || /nonce too low/i.test(reply.error?.message ?? "");
  const existingHash = typeof reply.result === "string" && reply.result.toLowerCase() === saved.hash.toLowerCase();
  if (!rejectedNonce && !existingHash) throw new Error("Nie uzyskano jednoznacznego wyniku ochrony przed replay. Sprawdź RPC.");
  const after = await readState();
  const logsAfter = await cards.queryFilter(cards.filters.Transferred(saved.uuid), original.blockNumber, "latest");
  const nonceAfter = await provider.getTransactionCount(saved.from, "latest");
  showComparison(before, after);
  if (!sameCard(before, after) || logsAfter.length !== logsBefore.length || nonceAfter !== nonceBefore) {
    throw new Error("Stan, historia lub nonce zmieniły się podczas testu. Powtórz próbę bez równoległych operacji.");
  }
  update("REJECTED", `Replay nie wykonał kolejnego transferu. ${rejectedNonce ? "Nonce został już wykorzystany." : "RPC zwrócił istniejący hash, a nie nową operację."} Te same bajty, podpis, hash i nonce ${saved.nonce}. Stan karty, liczba transferów i nonce nadawcy bez zmian.`, saved.hash);
  showCostState(update, "Bez opłaty", "Powtórne przesłanie nie wykonało nowej transakcji i nie pobrało kolejnej opłaty.", true);
}
function contractErrorName(error) {
  if (error.revert?.name) return error.revert.name;
  const data = error.data ?? error.info?.error?.data;
  if (data) {
    try { return contract().interface.parseError(typeof data === "string" ? data : data.data)?.name; } catch {}
  }
  return null;
}
function explainError(error) {
  const messages = {
    InvalidUuid: "Identyfikator karty nie może być pusty.", InvalidRecipient: "Nieprawidłowy adres odbiorcy.",
    CardAlreadyExists: "Karta o tym identyfikatorze już istnieje.", CardNotFound: "Nie znaleziono karty.",
    NotCardOwner: "Użytkownik nie jest aktualnym właścicielem karty.", CardAlreadyRedeemed: "Karta została już wykorzystana.",
    InvalidValue: "Wartość informacyjna musi być dodatnią liczbą całkowitą.",
  };
  const name = contractErrorName(error);
  if (messages[name]) return { status: "REJECTED", message: messages[name] };
  if (isError(error, "INSUFFICIENT_FUNDS")) return { status: "FAILED", message: "Brak ETH na opłatę transakcyjną. Zasil portfel zgodnie z README." };
  if (isError(error, "CALL_EXCEPTION")) return { status: "REJECTED", message: "Kontrakt odrzucił operację. Sprawdź właściciela, status karty i adres kontraktu." };
  if (isError(error, "TIMEOUT")) return { status: "FAILED", message: "Brak potwierdzenia w wyznaczonym czasie. Sprawdź transakcję przed ponowieniem." };
  if (error.code) return { status: "FAILED", message: "Nie udało się połączyć z siecią lub wykonać operacji. Sprawdź połączenie i saldo." };
  return { status: "FAILED", message: error.message || "Nie udało się wykonać operacji." };
}
function resultRow(operation) {
  $("results").querySelector(".empty")?.remove();
  const row = document.createElement("li");
  const heading = document.createElement("div"); heading.className = "result-heading";
  const status = document.createElement("span");
  const title = document.createElement("b"); title.textContent = `${operation} · ${labels[$("actor").value] ?? "System"} · ${$("card-id").value.trim()}`;
  const time = document.createElement("time"); time.textContent = new Date().toLocaleTimeString("pl-PL");
  const detail = document.createElement("p"); detail.className = "result-detail";
  const hash = document.createElement(config?.mode === "sepolia" ? "a" : "span"); hash.className = "result-hash";
  const cost = document.createElement("p"); cost.className = "result-detail result-cost";
  heading.append(status, title, time); row.append(heading, detail, cost, hash); $("results").prepend(row);
  const update = (state, message, transactionHash) => {
    status.textContent = state; status.className = `badge ${state.toLowerCase()}`;
    detail.textContent = message;
    if (transactionHash) {
      hash.textContent = transactionHash;
      if (config?.mode === "sepolia") { hash.href = `https://sepolia.etherscan.io/tx/${transactionHash}`; hash.target = "_blank"; hash.rel = "noopener noreferrer"; }
    }
  };
  update.cost = (message) => { cost.textContent = message; };
  return update;
}
async function operate(action) {
  if (busy) return;
  if (action === "replay" && savedTransfer) {
    contractAddress = savedTransfer.contract; $("contract").value = contractAddress;
    $("card-id").value = savedTransfer.label;
    const user = config.users.find((item) => item.address?.toLowerCase() === savedTransfer.from.toLowerCase());
    if (user) $("actor").value = user.name;
    showActor(); rememberContract();
  }
  setBusy(true);
  const update = resultRow(action.toUpperCase());
  let hash, receipt, beforeTransfer;
  broadcastHash = null;
  update("PENDING", "Przygotowywanie operacji…");
  showCostState(update, "Oczekiwanie", "Koszt transakcji będzie znany po potwierdzeniu.");
  if (action !== "read") resetProof();
  if (["transfer", "unsigned", "wrong-signature", "replay"].includes(action)) resetComparison();
  try {
    if (action === "read") {
      await readState(); update("SUCCESS", "Odczytano aktualny stan karty. Odczyt nie wymaga podpisu.");
      showCostState(update, "Bez opłaty", "Odczyt karty nie tworzy transakcji w blockchainie.", true); return;
    }
    if (action === "unsigned") { await testUnsigned(update); return; }
    if (action === "wrong-signature") { receipt = await testWrongSignature(update); return; }
    if (action === "replay") { await testReplay(update); return; }
    const wallet = await signer();
    let transaction;
    if (action === "deploy") {
      update("PENDING", "Podpisywanie i wysyłanie wdrożenia…");
      const request = await new ContractFactory(config.abi, config.bytecode, wallet).getDeployTransaction();
      transaction = await signAndBroadcast(wallet, request); hash = transaction.hash;
      update("PENDING", "Oczekiwanie na potwierdzenie wdrożenia…", hash);
      receipt = await transaction.wait(1, 120_000);
      if (receipt) showReceiptCost(update, receipt);
      if (receipt?.status !== 1) throw new Error("Nie potwierdzono wdrożenia.");
      if (!receipt.contractAddress) throw new Error("Brak adresu wdrożonego kontraktu w potwierdzeniu.");
      contractAddress = getAddress(receipt.contractAddress); $("contract").value = contractAddress;
      rememberContract(); clearState("Nowy pusty kontrakt. Możesz wystawić kartę A1.");
      let savedMessage;
      try {
        const saved = await fetch("/api/contracts", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transactionHash: hash }), signal: AbortSignal.timeout(20_000),
        });
        if (!saved.ok) throw new Error("Nie zapisano kontraktu.");
        savedMessage = "Zapisano w state/contracts.json.";
      } catch {
        savedMessage = "Nie udało się zapisać historii w state/contracts.json. Kontrakt jest wdrożony — zachowaj jego adres.";
      }
      update("SUCCESS", `Wdrożono pusty kontrakt ${contractAddress}, blok ${receipt.blockNumber}. ${savedMessage}`, hash);
      return;
    }
    const cards = contract(wallet), uuid = cardUuid();
    update("PENDING", "Podpisywanie i wysyłanie transakcji…");
    if (action === "issue") {
      const value = $("value").value.trim();
      if (!/^\d+$/.test(value)) throw new Error("Wpisz całkowitą wartość informacyjną karty.");
      transaction = await signAndBroadcast(wallet, await cards.issue.populateTransaction(uuid, recipient("issue-recipient"), BigInt(value)));
    } else if (action === "transfer") {
      beforeTransfer = await cards.getCard(uuid);
      $("comparison-before").textContent = describeCard(beforeTransfer);
      transaction = await signAndBroadcast(wallet, await cards.transfer.populateTransaction(uuid, recipient()), { transfer: { uuid } });
    }
    else transaction = await signAndBroadcast(wallet, await cards.redeem.populateTransaction(uuid));
    hash = transaction.hash;
    update("PENDING", "Transakcja wysłana. Oczekiwanie na potwierdzenie…", hash);
    receipt = await transaction.wait(1, 120_000);
    if (receipt) showReceiptCost(update, receipt);
    if (receipt?.status !== 1) throw new Error("Transakcja nie zakończyła się sukcesem.");
    if (action === "transfer" && savedTransfer?.hash === hash) {
      savedTransfer.status = "Potwierdzona — gotowa do próby replay"; renderReplay();
    }
    update("SUCCESS", `Transakcja potwierdzona w bloku ${receipt.blockNumber}.`, hash);
    try { const after = await readState(); if (beforeTransfer) showComparison(beforeTransfer, after); }
    catch { reportMessage("Transakcja potwierdzona, ale nie udało się odświeżyć stanu. Użyj Odczytaj kartę."); }
  } catch (error) {
    receipt = error.receipt ?? receipt;
    hash = receipt?.hash ?? hash ?? broadcastHash;
    if (action === "transfer" && savedTransfer?.hash === hash) {
      savedTransfer.status = receipt?.status === 1 ? "Potwierdzona" : receipt?.status === 0 ? "Odrzucona w bloku" : "Nie potwierdzono — sprawdź sieć";
      renderReplay();
    }
    const result = explainError(error); update(result.status, result.message, hash);
    if (receipt) showReceiptCost(update, receipt);
    else if (!broadcastHash) showCostState(update, "Bez opłaty", "Nie wysłano podpisanej transakcji do blockchaina.", true);
    else showCostState(update, "Brak potwierdzenia", "Nie można ustalić opłaty bez potwierdzenia. Sprawdź hash transakcji w sieci.");
    if (action !== "read" && !hasTransactionProof) $("signature-note").textContent = "Ta próba nie doszła do etapu podpisania transakcji. Sprawdź wynik operacji.";
    if (action !== "read" && action !== "deploy") {
      try { const after = await readState(); if (beforeTransfer) showComparison(beforeTransfer, after); } catch {}
    }
  } finally { await refreshWallets(receipt?.blockNumber); setBusy(false); }
}
function rememberContract() {
  if (config.mode === "sepolia") localStorage.setItem("giftCards:sepolia:contract", contractAddress);
}

async function loadLastContract() {
  if (busy) return;
  setBusy(true);
  const update = resultRow("WCZYTANIE KONTRAKTU");
  update("PENDING", "Odczytywanie ostatniego kontraktu z state/contracts.json…");
  try {
    const response = await fetch("/api/contracts/latest", { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error("Nie można odczytać state/contracts.json. Sprawdź plik i uprawnienia.");
    const { contract: saved } = await response.json();
    if (!saved) throw new Error("Brak zapisanego kontraktu dla tej sieci. Najpierw wdróż pusty kontrakt.");
    if (saved.chainId !== config.chainId || !isAddress(saved.address)) throw new Error("Zapisany kontrakt pochodzi z innej sieci lub ma nieprawidłowy adres.");
    if (await provider.getCode(saved.address) === "0x") throw new Error("Pod zapisanym adresem nie ma kontraktu w bieżącej sieci.");
    contractAddress = getAddress(saved.address); $("contract").value = contractAddress;
    rememberContract(); clearState("Wczytano kontrakt z pliku. Odczytaj wybraną kartę.");
    update("SUCCESS", `Wczytano ${contractAddress} z state/contracts.json. Wdrożenie w bloku ${saved.blockNumber}.`, saved.transactionHash);
  } catch (error) {
    update("FAILED", error.code ? "Nie udało się wczytać lub sprawdzić kontraktu. Sprawdź plik i RPC." : error.message);
  } finally {
    showCostState(update, "Bez opłaty", "Wczytanie adresu z pliku nie tworzy transakcji.", true);
    setBusy(false);
  }
}

async function start() {
  setBusy(true);
  config = await (await fetch("/api/config")).json();
  const request = new FetchRequest(`${location.origin}/rpc`); request.timeout = 20_000;
  provider = new JsonRpcProvider(request, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
  provider.pollingInterval = 1000;
  if (Number((await provider.getNetwork()).chainId) !== config.chainId) throw new Error("Nieprawidłowa sieć RPC.");
  $("network").textContent = config.mode === "demo" ? "DEMO · sieć lokalna" : "Ethereum Sepolia";
  for (const user of config.users) if (user.encrypted) encryptedWallets.set(user.name, user.encrypted);
  renderUsers(); renderWallets(); showActor(); renderReplay();
  contractAddress = (config.mode === "sepolia" ? localStorage.getItem("giftCards:sepolia:contract") : "") || config.contractAddress || "";
  $("contract").value = contractAddress;
  $("actor").addEventListener("change", showActor);
  for (const name of ["issue", "read", "transfer", "redeem", "unsigned", "wrong-signature", "replay", "deploy"]) $(name).addEventListener("click", () => operate(name));
  $("lock-wallets").addEventListener("click", () => {
    if (busy) return;
    unlockedWallets.clear(); showActor();
    reportMessage("Usunięto odblokowane portfele z pamięci aplikacji. Zachowana podpisana transakcja nadal może posłużyć do testu R8 bez ponownego odblokowania.", "SUCCESS");
  });
  $("use-contract").addEventListener("click", () => {
    const address = $("contract").value.trim();
    if (!isAddress(address)) { reportMessage("Podaj prawidłowy adres kontraktu.", "FAILED"); return; }
    contractAddress = getAddress(address); rememberContract(); clearState("Wybrano kontrakt. Odczytaj kartę."); reportMessage(`Wybrano kontrakt ${contractAddress}.`, "SUCCESS");
  });
  $("load-contract").addEventListener("click", loadLastContract);
  $("card-id").addEventListener("input", () => { clearState("Zmieniono identyfikator. Odczytaj kartę."); resetComparison(); });
  $("clear-log").addEventListener("click", () => $("results").replaceChildren());
  $("refresh-wallets").addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try { await refreshWallets(); } finally { setBusy(false); }
  });
  await refreshWallets();
  setBusy(false);
}
start().catch(() => { reportMessage("Nie udało się połączyć. Sprawdź konfigurację serwera i RPC, a następnie odśwież stronę.", "FAILED"); });
