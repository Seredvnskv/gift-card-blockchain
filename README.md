# Karty podarunkowe na blockchainie

System cyfrowych aktywów (jednorazowe karty podarunkowe) na przedmiot *Kryptowaluty i technologie
blockchain*. Karta ma `uuid`, właściciela i status `ACTIVE` / `REDEEMED`; operacje: `issue`,
`transfer`, `redeem`. Wymagania: [`docs/Wymagania projektowe Blockchain.pdf`](docs/Wymagania%20projektowe%20Blockchain.pdf)

**Ścieżka B (publiczny blockchain):** stan jest w kontrakcie `GiftCards` na **Ethereum Sepolia**
(chainId 11155111). Aplikacja nie ma bazy danych – czyta stan z sieci i wysyła transakcje podpisane
kluczem użytkownika.

Stos: Solidity 0.8.28, Hardhat 3 (+ Ignition), viem, Node.js ≥ 22.18, explorer https://sepolia.etherscan.io

## Struktura

```
contracts/GiftCards.sol   kontrakt: issue / transfer / redeem / getCard + zdarzenia
test/                     testy na lokalnym łańcuchu (R1–R6, R9, keystore, T13)
src/cli.ts                interfejs CLI, wyniki SUCCESS / REJECTED
src/cards.ts              odczyt stanu, issue, redeem
src/signed.ts             podpisany transfer, zapis do ops/, send, replay, inspect (R7, R8)
src/conflict.ts           konfliktujące operacje z tym samym nonce przez dwa RPC (T13)
src/history.ts            historia karty ze zdarzeń kontraktu (R9)
src/chain.ts              2 RPC z fallbackiem i przełącznikiem rpc on/off (R12)
src/keystore.ts           portfele użytkowników zaszyfrowane hasłem (R7)
scripts/verify-card.ts    odczyt karty bez aplikacji, eth_call do RPC 2 (T10)
scripts/check-env.ts      sprawdzenie RPC i sald
```

## Uruchomienie

```bash
npm ci && npm run compile && npm test       # testy nie wymagają .env ani ETH
npm run deployer:create                     # tworzy .env z kluczem deployera
npm run -s cli -- wallet create alice       # to samo dla bob i charlie – pyta o hasło
```

W `.env` ustaw `RPC_URL_1` (domyślnie PublicNode) i `RPC_URL_2` (drugi dostawca, np. Alchemy z kluczem API).
Zasil deployera, Alice, Boba i Charliego testowym ETH z kranu Sepolii (ok. 0,05 ETH na konto), potem:

```bash
npm run check          # oba RPC OK, konta mają środki
npm run deploy         # wdrożenie kontraktu (nowy pusty: npm run deploy -- --reset)
npm run -s cli         # tryb interaktywny; pojedyncze polecenie: npm run -s cli -- show A1
```

Adres kontraktu jest brany z `ignition/deployments/` albo z `GIFTCARDS_ADDRESS` w `.env` (ma pierwszeństwo).
Z Gita wykluczone są `.env`, `ignition/deployments/`, `users.json`, `labels.json` i `ops/`.

| Zmienna `.env` | Znaczenie |
|---|---|
| `RPC_URL_1`, `RPC_URL_2` | dwa niezależne endpointy Sepolii (różni dostawcy) |
| `DEPLOYER_PRIVATE_KEY` | konto „sklepu”, które wdraża kontrakt i wydaje karty; nie ma uprawnień do cudzych kart |
| `GIFTCARDS_ADDRESS` | opcjonalny adres kontraktu |
| `ETHERSCAN_API_KEY` | opcjonalny, tylko do `npm run verify` |

## Klucze użytkowników (R7)

Klucze Alice, Boba i Charliego są w portfelach poza projektem: `~/.giftcards-wallet/<użytkownik>.json`,
zaszyfrowane hasłem użytkownika (keystore v3: scrypt + AES-128-CTR, jak geth/MetaMask). Aplikacja zna
tylko publiczne adresy (`users.json`). Przy `transfer`, `redeem` i `sign` CLI pyta o hasło i odszyfrowuje
klucz tylko w pamięci. Sieć odzyskuje nadawcę z podpisu (`msg.sender`), a kontrakt sprawdza, czy to
właściciel karty. Stary jawny klucz można zaszyfrować: `wallet import <użytkownik> <plik.key>`.

## Polecenia CLI

| Polecenie | Co robi |
|---|---|
| `issue <etykieta> <odbiorca> [--value PLN]` | deployer wydaje kartę; etykieta (np. `A1`) to skrót do uuid |
| `transfer <karta> <od> <do>` | hasło `<od>` → podpis, zapis do `ops/`, wysłanie |
| `transfer <karta> <od> <do> --unsigned` | próba bez podpisu `<od>` – RPC odrzuca |
| `redeem <karta> <użytkownik>` | hasło → wykorzystanie karty |
| `sign transfer <karta> <od> <do> [--nonce N]` | tylko podpis do `ops/`, bez wysyłania |
| `send <plik>` / `replay [plik]` | wysłanie / ponowne wysłanie tej samej podpisanej operacji (T8) |
| `inspect [plik]` | adres podpisującego odzyskany z podpisu |
| `conflict <plik-T1> <plik-T2>` | T1 przez RPC 1 i T2 przez RPC 2 równocześnie; wygrywa jedna (T13) |
| `show <karta>` / `list` | stan karty / wszystkie karty |
| `history <karta>` | historia operacji ze zdarzeń kontraktu (R9) |
| `compare <karta> [--finalized]` | stan osobno z RPC 1 i RPC 2 i porównanie (T11); w bloku finalnym (T14) |
| `rpc` / `rpc off <n>` / `rpc on <n>` | stan RPC / odłączenie / przywrócenie (T12) |
| `wallet list \| create <u> \| import <u> <plik>` | portfele użytkowników |

`<karta>` to etykieta albo uuid `0x…`. Każda operacja kończy się **SUCCESS** albo **REJECTED** (z powodem)
i stanem karty. Odrzucone transfery to prawdziwe transakcje – widać je w explorerze ze statusem *Fail*.

## Scenariusze testów

```
# T1–T6
issue A1 alice                  # T1: alice, ACTIVE
show A1                         # T2: właściciel alice
transfer A1 alice bob           # T3: SUCCESS, bob
transfer A1 charlie charlie     # T4: REJECTED – NotCardOwner, nadal bob
redeem A1 bob                   # T5: SUCCESS, REDEEMED
redeem A1 bob                   # T6: REJECTED – CardAlreadyRedeemed
transfer A1 bob charlie         # T6: REJECTED, nadal bob, REDEEMED

# T7–T8
issue A2 alice
transfer A2 alice bob --unsigned    # REJECTED – brak podpisu Alice
transfer A2 charlie bob             # hasło Charliego → REJECTED – NotCardOwner
transfer A2 alice bob               # hasło Alice → SUCCESS, zapis ops/A2-alice-bob.json
inspect                             # podpisane przez: alice
replay                              # T8: REJECTED – ta sama transakcja już jest w bloku (nonce zużyty)

# T9
issue A3 alice
transfer A3 alice bob
transfer A3 bob charlie
redeem A3 charlie
history A3                          # ISSUE, TRANSFER, TRANSFER, REDEEM; charlie, REDEEMED
```

**T9:** historia pochodzi ze zdarzeń `Issued`/`Transferred`/`Redeemed` kontraktu. Wpis ma typ, uuid,
nadawcę, odbiorcę i identyfikator `<hash tx>:<indeks zdarzenia>`.

**T10** – po zamknięciu CLI (`exit`):
```bash
npm run -s verify-card -- A3        # osobny skrypt, surowy eth_call do RPC 2 → charlie, REDEEMED
```
Skrypt nie używa kodu z `src/`. Alternatywnie Etherscan → kontrakt → zakładka *Events* (Topic 1 = uuid A3).

**T11–T12:**
```
issue A4 alice
transfer A4 alice bob
compare A4                          # T11: PublicNode i Alchemy: bob, ACTIVE → ZGODNE
rpc off 1                           # T12: odłączenie RPC 1
transfer A4 bob charlie             # SUCCESS, „tx wysłana przez RPC 2”
rpc on 1
compare A4                          # oba RPC: charlie, ACTIVE → ZGODNE
```
Odłączone RPC nie dostaje żadnych zapytań, fallback przełącza na RPC 2, a po powrocie RPC 1 od razu
pokazuje aktualny stan.

**T13–T14:**
```
issue A5 alice
sign transfer A5 alice bob          # hasło Alice, nic nie wysłane
sign transfer A5 alice charlie      # ten sam nonce (nic jeszcze nie wysłano)
conflict ops/A5-alice-bob.json ops/A5-alice-charlie.json
compare A5 --finalized              # T14: po ~13–19 min SUCCESS (wcześniej NIESFINALIZOWANE)
```
Obie operacje Alice mają ten sam nonce. Sieć przyjmie do bloku tylko jedną; druga jest nieważna
(nonce zużyty). Rozstrzyga sieć, nie administrator. `conflict` kończy się po uzgodnieniu – zwycięzca
jest w bloku według obu RPC (kilkanaście sekund) – i przed wysłaniem sprawdza, czy karta należy do Alice.

T14 (ścieżka B): bez sztucznej partycji; po finalizacji oba RPC podają ten sam numer i hash bloku
finalnego i tego samego właściciela A5. Finalizacja na Sepolii trwa 2 epoki (≈ 13 min, czasem do 19);
inne sieci testowe z instrukcji (L2) finalizują się tyle samo albo dłużej.

## Co realizuje nasz kod, a co sieć

| Wymaganie | Nasz kod | Infrastruktura (Ethereum) |
|---|---|---|
| R1–R6 | kontrakt: unikalny uuid, statusy, `NotCardOwner`, `CardAlreadyRedeemed` | wykonanie kontraktu |
| R7 | portfele zaszyfrowane hasłem, podpis po stronie użytkownika | weryfikacja podpisu, `msg.sender` |
| R8 | `replay` | nonce konta – ta sama transakcja tylko raz |
| R9 | zdarzenia w kontrakcie, `history` | trwały zapis logów |
| R10 | `verify-card` | niezależny dostawca RPC |
| R11–R12 | `compare`, 2 RPC z fallbackiem, `rpc off/on` | replikacja stanu na węzłach |
| R13 | `sign`, `conflict` | nonce: tylko jedna transakcja konta z danym nonce |
| R14 | `compare --finalized` | konsensus i finalność |

## Przed prezentacją

```bash
npm run deploy -- --reset      # czysty stan (wyczyść GIFTCARDS_ADDRESS w .env albo wpisz nowy adres)
npm run check                  # oba RPC OK, środki na kontach
```

Testy idą w kolejności T1–T14. Po T13 trzeba poczekać na finalizację przed T14 (~13–19 min);
`compare A5 --finalized` można uruchamiać wielokrotnie, aż pokaże SUCCESS.
