# Karty podarunkowe na blockchainie

Projekt na przedmiot *Kryptowaluty i technologie blockchain*, czyli system cyfrowych aktywów
(jednorazowe karty podarunkowe). Każda karta ma unikalny `uuid`, właściciela i status `ACTIVE` / `REDEEMED`.
Obsługiwane operacje to `issue` (wydanie), `transfer` (przekazanie) i `redeem` (wykorzystanie).

Realizujemy go **ścieżką B (publiczny blockchain)**: autorytatywny stan jest w kontrakcie `GiftCards`
w sieci testowej, a aplikacja nie ma własnej bazy danych. Tylko czyta stan i wysyła transakcje
podpisane kluczem użytkownika.

Wymagania: [`docs/Wymagania projektowe Blockchain.pdf`](docs/Wymagania%20projektowe%20Blockchain.pdf)

Adres kontraktu zmienia się przy każdym nowym deployu. Aktualny jest w `.env` (`GIFTCARDS_ADDRESS`)
i wypisuje go CLI przy starcie. W explorerze: `https://sepolia.etherscan.io/address/<adres>#code`.

## Stos

- Solidity 0.8.28, **Hardhat 3** (kompilacja, testy, deploy przez Hardhat Ignition)
- **viem** (klient TypeScript), Node.js ≥ 22.18 (uruchamia `.ts` bezpośrednio)
- Sieć: **Ethereum Sepolia** (chainId 11155111), explorer: https://sepolia.etherscan.io

## Stan realizacji

| Wymaganie | Stan | Realizacja |
|-----------|------|------------|
| R1–R6 (3,0) | ✔ | Logika kontraktu `GiftCards.sol`: unikalny uuid, właściciel, status, odrzucanie przez `revert` |
| R7 (3,5) | ✔ | Klucze tylko lokalnie (`wallets/*.key`). Sieć weryfikuje podpis i ustala `msg.sender`, a kontrakt sprawdza, czy to właściciel |
| R8 (3,5) | ✔ | Nonce w podpisanej transakcji, więc powtórkę odrzuca sieć (`nonce too low`). `sign` / `send` w `src/signed.ts` |
| R9–R10 (4,0) | ✗ | Kontrakt emituje zdarzenia, a stan można odczytać w Etherscan. Brakuje polecenia `history` i skryptu weryfikującego |
| R11–R12 (4,5) | ✗ | Dwa RPC z automatycznym przełączaniem już są w `src/chain.ts`. Brakuje demonstracji |
| R13–R14 (5,0) | ✗ | Do zrobienia: konfliktujące transakcje z tym samym nonce |

## Struktura

```
contracts/GiftCards.sol        kontrakt (issue / transfer / redeem / getCard + zdarzenia)
test/GiftCards.ts              testy jednostkowe R1–R6 na lokalnym łańcuchu
ignition/modules/GiftCards.ts  moduł deployu

src/cli.ts                     interfejs: polecenia, wypisywanie SUCCESS / REJECTED
src/cards.ts                   operacje na kontrakcie: odczyt, issue, transfer, redeem
src/signed.ts                  podpisane operacje: sign, send, inspect, unsigned (R7, R8)
src/chain.ts                   klienci viem: 2 RPC z fallbackiem, portfele użytkowników
src/labels.ts                  etykiety A1… ↔ uuid kart (labels.json)

scripts/create-accounts.ts     generuje klucze Alice/Bob/Charlie w wallets/*.key
scripts/create-deployer.ts     generuje klucz deployera do .env
scripts/check-env.ts           sprawdza oba RPC i saldo gas użytkowników

wallets/                       lokalne klucze prywatne użytkowników (gitignored)
ops/                           zapisane podpisane operacje (gitignored)
```

## Uruchomienie

```bash
npm install
npm run compile
npm test                       # testy lokalne, czysty stan przy każdym uruchomieniu

cp .env.example .env           # uzupełnij RPC_URL_2 i ETHERSCAN_API_KEY (opis niżej)
npm run deployer:create        # generuje DEPLOYER_PRIVATE_KEY i zapisuje w .env
npm run accounts:create        # tworzy wallets/alice.key, bob.key, charlie.key
# zasil adresy deployera, Alice, Boba i Charliego z kranu Ethereum Sepolia (ok. 0,05 ETH na konto)
npm run check                  # oba RPC działają? czy użytkownicy mają gas?

npm run deploy                 # wdraża GiftCards; adres wpisz do GIFTCARDS_ADDRESS
npm run verify                 # publikuje kod źródłowy na Etherscan/Blockscout/Sourcify
```

## Aplikacja (CLI)

```bash
npm run -s cli                              # tryb interaktywny: wpisujesz kolejne polecenia, wyjście: exit
npm run -s cli -- show A1                   # albo pojedyncze polecenie
```

W trybie interaktywnym można wkleić kilka poleceń naraz: wykonają się po kolei.

Operacje podstawowe (`src/cards.ts`):

| Polecenie | Co robi |
|-----------|---------|
| `issue <etykieta> <odbiorca> [--value <PLN>]` | deployer („sklep”) wydaje nową kartę; etykieta (np. `A1`) to skrót do jej uuid |
| `transfer <karta> <od> <do>` | `<od>` podpisuje przekazanie karty do `<do>` |
| `redeem <karta> <użytkownik>` | wykorzystanie karty |
| `show <karta>` | aktualny stan karty odczytany z blockchaina |
| `list` | wszystkie etykiety i stan ich kart |
| `help` / `exit` | pomoc / wyjście |

Podpisane operacje (R7/R8, `src/signed.ts`):

| Polecenie | Co robi |
|-----------|---------|
| `sign transfer <karta> <od> <do>` | `<od>` podpisuje transfer swoim kluczem i zapisuje go do `ops/*.json`, bez wysyłania |
| `send <plik>` | wysyła dokładnie tę podpisaną transakcję; ponowne wysłanie = próba powtórki (T8) |
| `inspect <plik>` | odzyskuje z podpisu adres podpisującego (tak jak sieć ustala `msg.sender`) |
| `unsigned transfer <karta> <od> <do>` | próba transferu bez podpisu `<od>` (`eth_sendTransaction`), RPC odrzuca |

`<karta>` to etykieta (np. `A1`) albo pełny uuid `0x…`. Użytkownicy: `alice`, `bob`, `charlie`.
Każda operacja kończy się wynikiem **SUCCESS** albo **REJECTED** (z powodem) i aktualnym stanem karty.

## Scenariusze testów

Scenariusz T1–T6:

```
issue A1 alice                      # T1: SUCCESS – A1 należy do alice, ACTIVE
show A1                             # T2: właściciel alice
transfer A1 alice bob               # T3: SUCCESS – A1 należy do bob
transfer A1 charlie charlie         # T4: REJECTED – NotCardOwner, nadal bob
redeem A1 bob                       # T5: SUCCESS – status REDEEMED
redeem A1 bob                       # T6: REJECTED – CardAlreadyRedeemed
transfer A1 bob charlie             # T6: REJECTED – CardAlreadyRedeemed, nadal bob
```

Scenariusz T7–T8:

```
issue A2 alice
unsigned transfer A2 alice bob      # REJECTED – brak podpisu
transfer A2 charlie bob             # REJECTED – NotCardOwner (podpis Charliego)
sign transfer A2 alice bob          # zapis ops/A2-alice-bob.json
inspect ops/A2-alice-bob.json       # podpisane przez: alice
send ops/A2-alice-bob.json          # SUCCESS – A2 należy do bob
send ops/A2-alice-bob.json          # T8: REJECTED – nonce zużyty
```

## Zmienne w `.env`

| Zmienna | Co to jest |
|---------|------------|
| `RPC_URL_1` | Główny endpoint RPC Ethereum Sepolia. Domyślnie publiczny `https://ethereum-sepolia-rpc.publicnode.com` (PublicNode), bez klucza |
| `RPC_URL_2` | Drugi, niezależny endpoint od innego dostawcy (np. Alchemy, QuickNode). Służy jako zapasowy (R12) i do niezależnej weryfikacji (R10, R11, R14) |
| `DEPLOYER_PRIVATE_KEY` | Klucz prywatny konta, które wdraża kontrakt i wydaje karty. To konto zespołu/„administratora”, osobne od Alice, Boba i Charliego. Nie daje żadnych uprawnień do cudzych kart |
| `GIFTCARDS_ADDRESS` | Adres kontraktu na blockchainie, zwracany przez `npm run deploy`. Aplikacja wysyła na niego transakcje i z niego czyta stan. Opcjonalny: bez niego adres jest brany z `ignition/deployments/chain-11155111/` |
| `ETHERSCAN_API_KEY` | Darmowy klucz API z etherscan.io. Potrzebny tylko do `npm run verify`, czyli publikacji kodu źródłowego. Dzięki temu stan karty można odczytać w zakładce *Read Contract* w explorerze (T10, T11) |

## Przed prezentacją

```bash
npm run deploy -- --reset      # nowy, pusty kontrakt (czysty stan); zaktualizuj GIFTCARDS_ADDRESS
npm run verify                 # publikacja kodu nowego kontraktu
npm run check                  # oba RPC działają, konta mają środki
```

Etykiety (`labels.json`) są zapisywane osobno dla każdego adresu kontraktu, więc po nowym deployu lista kart jest pusta.
