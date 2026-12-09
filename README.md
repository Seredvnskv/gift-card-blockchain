# Karty podarunkowe na blockchainie

Projekt na przedmiot *Kryptowaluty i technologie blockchain*, czyli system cyfrowych aktywów
(jednorazowe karty podarunkowe). Każda karta ma unikalny `uuid`, właściciela i status `ACTIVE` / `REDEEMED`.
Obsługiwane operacje to `issue` (wydanie), `transfer` (przekazanie) i `redeem` (wykorzystanie).

Realizujemy go **ścieżką B (publiczny blockchain)**: autorytatywny stan jest w kontrakcie `GiftCards`
w sieci testowej, a aplikacja nie ma własnej bazy danych. Tylko czyta stan i wysyła transakcje
podpisane kluczem użytkownika.

Wymagania: [`docs/Wymagania projektowe Blockchain.pdf`](docs/Wymagania%20projektowe%20Blockchain.pdf)

Każda nowa instalacja wymaga wdrożenia własnego kontraktu. Dane wcześniejszych wdrożeń
nie są przechowywane w repozytorium. Adres aktualnego kontraktu wypisuje CLI przy starcie;
można go też ustawić w `.env` (`GIFTCARDS_ADDRESS`). W explorerze:
`https://sepolia.etherscan.io/address/<adres>#code`.

## Stos

- Solidity 0.8.28, **Hardhat 3** (kompilacja, testy, deploy przez Hardhat Ignition)
- **viem** (klient TypeScript), Node.js ≥ 22.18 (uruchamia `.ts` bezpośrednio)
- Sieć: **Ethereum Sepolia** (chainId 11155111), explorer: https://sepolia.etherscan.io

## Struktura

```
contracts/GiftCards.sol        kontrakt (issue / transfer / redeem / getCard + zdarzenia)
test/GiftCards.ts              testy jednostkowe R1–R6 na lokalnym łańcuchu
ignition/modules/GiftCards.ts  moduł deployu

src/cli.ts                     interfejs: polecenia, wypisywanie SUCCESS / REJECTED
src/cards.ts                   operacje na kontrakcie: odczyt, issue, redeem
src/signed.ts                  transfer z podpisem: podpis, zapis do ops/, wysłanie, replay, inspect (R7, R8)
src/chain.ts                   klienci viem: 2 RPC z fallbackiem, portfele użytkowników
src/labels.ts                  etykiety A1… ↔ uuid kart (labels.json)

scripts/create-accounts.ts     generuje klucze Alice/Bob/Charlie w wallets/*.key
scripts/create-deployer.ts     generuje klucz deployera do .env
scripts/check-env.ts           sprawdza oba RPC i saldo gas użytkowników

wallets/                       lokalne klucze prywatne użytkowników (gitignored)
ops/                           zapisane podpisane operacje (gitignored)
```

## Uruchomienie od zera

To aplikacja w terminalu (CLI), bez interfejsu w przeglądarce. Zainstaluj Node.js
w wersji co najmniej 22.18 oraz npm. Polecenia wykonuj w katalogu projektu.
Na Windows, jeśli PowerShell blokuje `npm.ps1`, używaj `npm.cmd` zamiast `npm`.

### 1. Instalacja i sprawdzenie kodu

```bash
npm ci
npm run compile
npm run typecheck
npm test
```

Testy uruchamiają własny lokalny łańcuch i nie wymagają `.env`, kont ani testowego ETH.
Nie trzeba osobno uruchamiać `npm run node`.

### 2. Konfiguracja i konta

```bash
npm run deployer:create
npm run accounts:create
```

Pierwsze polecenie automatycznie kopiuje `.env.example` do `.env`, jeśli plik nie istnieje,
i zapisuje w nim nowy klucz deployera. Drugie tworzy klucze Alice, Boba i Charliego
w `wallets/*.key`. Ponowne wykonanie tych poleceń zachowuje istniejące klucze.

W pliku `.env`:

- pozostaw `RPC_URL_1` lub podaj własny endpoint Ethereum Sepolia;
- zastąp przykładowy `RPC_URL_2` prawdziwym endpointem Sepolii od drugiego dostawcy
  (np. Alchemy; wpisz pełny URL z własnym kluczem API);
- pozostaw `GIFTCARDS_ADDRESS` puste przed pierwszym wdrożeniem;
- `ETHERSCAN_API_KEY` możesz pozostawić puste, jeśli nie weryfikujesz kodu w explorerze.

Klucz API dostawcy RPC to inna wartość niż klucz prywatny portfela.
`.env` i `wallets/*.key` są wykluczone z Gita — zachowaj je lokalnie.

### 3. Zasilenie kont

Skrypty tworzące konta wypisują ich publiczne adresy. Zasil **deployer, Alice, Bob i Charlie**
testowym ETH z kranu (faucet) Ethereum Sepolia. README projektu zakłada orientacyjnie
około 0,05 testowego ETH na konto; rzeczywiste zużycie zależy od opłat sieciowych.
Następnie sprawdź połączenia i salda:

```bash
npm run check
```

Oba RPC powinny zgłaszać `OK`, a konta mieć środki na gas. Samo utworzenie kluczy
nie zasila kont. Bez środków nie wykonasz deployu ani operacji zapisujących stan.

### 4. Wdrożenie własnego kontraktu i start CLI

```bash
npm run deploy
npm run -s cli
```

Deploy zapisuje adres w `ignition/deployments/chain-11155111/deployed_addresses.json`.
Jeśli `GIFTCARDS_ADDRESS` w `.env` jest puste, CLI automatycznie używa tego adresu.
Możesz też wpisać tam adres otrzymany po deployu — wartość z `.env` ma pierwszeństwo.

W uruchomionym CLI wpisuj polecenia bez komentarzy:

```text
issue A1 alice
show A1
transfer A1 alice bob
redeem A1 bob
exit
```

Przy kolejnych uruchomieniach wystarczy `npm run -s cli`. Nie generuj ponownie kont
ani nie wdrażaj kontraktu, jeśli chcesz kontynuować pracę z tym samym stanem.

Opcjonalnie, po ustawieniu `ETHERSCAN_API_KEY`, opublikuj kod kontraktu:

```bash
npm run verify
```

### 5. Nowy, pusty kontrakt

Zachowaj istniejące, zasilone konta. Wyczyść `GIFTCARDS_ADDRESS` w `.env`, a następnie:

```bash
npm run deploy -- --reset
npm run -s cli
```

CLI odczyta adres nowego wdrożenia. Jeśli wpisujesz adres ręcznie do `.env`, zaktualizuj
go po deployu. Poprzedni kontrakt i jego dane pozostają w blockchainie.

Cały katalog `ignition/deployments/` jest wykluczony z Gita, podobnie jak `.env`,
`wallets/*.key`, `labels.json` i `ops/`. Na GitHub trafiają kod kontraktu i moduł wdrożenia,
a każda osoba po pobraniu projektu tworzy własne konta i wdraża własny kontrakt.

## Aplikacja (CLI)

```bash
npm run -s cli                              # tryb interaktywny: wpisujesz kolejne polecenia, wyjście: exit
npm run -s cli -- show A1                   # albo pojedyncze polecenie
```

W trybie interaktywnym można wkleić kilka poleceń naraz: wykonają się po kolei.

Operacje (`src/cards.ts`, `src/signed.ts`):

| Polecenie | Co robi |
|-----------|---------|
| `issue <etykieta> <odbiorca> [--value <PLN>]` | deployer („sklep”) wydaje nową kartę; etykieta (np. `A1`) to skrót do jej uuid |
| `transfer <karta> <od> <do>` | `<od>` podpisuje transfer swoim kluczem (`wallets/<od>.key`), operacja z podpisem trafia do `ops/*.json` i jest wysyłana do sieci |
| `transfer <karta> <od> <do> --unsigned` | próba transferu bez podpisu `<od>` (`eth_sendTransaction`), RPC odrzuca |
| `redeem <karta> <użytkownik>` | wykorzystanie karty |
| `replay [plik]` | wysyła ponownie dokładnie tę samą podpisaną operację (domyślnie ostatnią), bez nowego podpisu (T8) |
| `inspect [plik]` | odzyskuje z podpisu adres podpisującego, tak jak sieć ustala `msg.sender` (domyślnie ostatnia operacja) |
| `show <karta>` | aktualny stan karty odczytany z blockchaina |
| `list` | wszystkie etykiety i stan ich kart |
| `help` / `exit` | pomoc / wyjście |

Każdy `transfer` jest prawdziwą podpisaną transakcją, więc także odrzucone próby (T4, T6, T7)
trafiają do bloku i są widoczne w explorerze ze statusem *Fail*. Kosztuje to trochę testowego gazu
i trwa około jednego bloku (~12 s).

`<karta>` to etykieta (np. `A1`) albo pełny uuid `0x…`. Użytkownicy: `alice`, `bob`, `charlie`.
Każda operacja kończy się wynikiem **SUCCESS** albo **REJECTED** (z powodem) i aktualnym stanem karty.

## Scenariusze testów

Scenariusz T1–T6:

```
issue A1 alice                      # T1: SUCCESS – A1 należy do alice, ACTIVE
show A1                             # T2: właściciel alice
transfer A1 alice bob               # T3: SUCCESS – A1 należy do bob
transfer A1 charlie charlie         # T4: REJECTED w bloku – NotCardOwner, nadal bob
redeem A1 bob                       # T5: SUCCESS – status REDEEMED
redeem A1 bob                       # T6: REJECTED – CardAlreadyRedeemed
transfer A1 bob charlie             # T6: REJECTED w bloku – CardAlreadyRedeemed, nadal bob
```

Scenariusz T7–T8:

```
issue A2 alice
transfer A2 alice bob --unsigned    # REJECTED – brak podpisu Alice, A2 nadal u alice
transfer A2 charlie bob             # REJECTED w bloku – podpis Charliego, NotCardOwner, A2 nadal u alice
transfer A2 alice bob               # SUCCESS – podpis Alice, zapis ops/A2-alice-bob.json, A2 należy do bob
inspect                             # podpisane przez: alice (adres odzyskany z podpisu)
replay                              # T8: REJECTED – powtórka, ta transakcja jest już w bloku (nonce zużyty)
```

Transakcja Charliego trafia do sieci: węzły weryfikują podpis (nadawca = Charlie), a kontrakt
odrzuca ją, bo `msg.sender` nie jest właścicielem (`GiftCards.sol`, `activeOwnedCard`).
Plik `ops/A2-alice-bob.json` zawiera dokładną treść operacji i podpis Alice (bez klucza prywatnego);
`replay` wysyła te same bajty jeszcze raz.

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
# Najpierw wyczyść GIFTCARDS_ADDRESS w .env lub zaktualizuj je po deployu.
npm run deploy -- --reset      # nowy, pusty kontrakt (czysty stan)
npm run verify                 # publikacja kodu nowego kontraktu
npm run check                  # oba RPC działają, konta mają środki
```

Etykiety (`labels.json`) są zapisywane osobno dla każdego adresu kontraktu, więc po nowym deployu lista kart jest pusta.
