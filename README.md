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
test/GiftCards.ts              testy jednostkowe R1–R6 i R9 na lokalnym łańcuchu
ignition/modules/GiftCards.ts  moduł deployu

src/cli.ts                     interfejs: polecenia, wypisywanie SUCCESS / REJECTED
src/cards.ts                   operacje na kontrakcie: odczyt, issue, redeem
src/signed.ts                  transfer z podpisem: podpis, zapis do ops/, wysłanie, replay, inspect (R7, R8)
src/history.ts                 historia karty ze zdarzeń kontraktu (R9)
src/chain.ts                   klienci viem: 2 RPC z fallbackiem, portfel deployera
src/keystore.ts                portfele użytkowników zaszyfrowane hasłem (R7)
src/users.ts                   publiczne adresy użytkowników (users.json)
src/labels.ts                  etykiety A1… ↔ uuid kart (labels.json)

scripts/create-deployer.ts     generuje klucz deployera do .env
scripts/check-env.ts           sprawdza oba RPC i saldo gas użytkowników
scripts/verify-card.ts         odczyt stanu karty bez CLI, jednym zapytaniem eth_call do RPC 2 (T10)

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
npm run -s cli -- wallet create alice
npm run -s cli -- wallet create bob
npm run -s cli -- wallet create charlie
```

Pierwsze polecenie automatycznie kopiuje `.env.example` do `.env`, jeśli plik nie istnieje,
i zapisuje w nim nowy klucz deployera. Kolejne tworzą portfele Alice, Boba i Charliego:
każdy pyta o hasło użytkownika (wpisywane bez wyświetlania) i zapisuje klucz
zaszyfrowany tym hasłem poza projektem (zob. „Klucze użytkowników (R7)”). Istniejącego portfela
polecenie nie nadpisuje.

W pliku `.env`:

- pozostaw `RPC_URL_1` lub podaj własny endpoint Ethereum Sepolia;
- zastąp przykładowy `RPC_URL_2` prawdziwym endpointem Sepolii od drugiego dostawcy
  (np. Alchemy; wpisz pełny URL z własnym kluczem API);
- pozostaw `GIFTCARDS_ADDRESS` puste przed pierwszym wdrożeniem;
- `ETHERSCAN_API_KEY` możesz pozostawić puste, jeśli nie weryfikujesz kodu w explorerze.

Klucz API dostawcy RPC to inna wartość niż klucz prywatny portfela.
`.env` jest wykluczony z Gita — zachowaj go lokalnie. Portfele użytkowników leżą poza projektem.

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
`users.json`, `labels.json` i `ops/`. Na GitHub trafiają kod kontraktu i moduł wdrożenia,
a każda osoba po pobraniu projektu tworzy własne konta i wdraża własny kontrakt.

## Klucze użytkowników (R7)

Aplikacja nie przechowuje kluczy Alice, Boba ani Charliego i zna tylko ich publiczne adresy
(`users.json`). Klucz każdego użytkownika jest w jego portfelu:

- plik `~/.giftcards-wallet/<użytkownik>.json` (Windows: `C:\Users\<konto>\.giftcards-wallet\`), poza projektem;
- klucz jest zaszyfrowany hasłem użytkownika w standardowym formacie keystore v3
  (scrypt + AES-128-CTR, ten sam co geth i MetaMask); w pliku jawny jest tylko adres;
- przy `transfer`, `redeem` i `sign` CLI pyta o hasło (bez wyświetlania), odszyfrowuje klucz
  tylko w pamięci na czas podpisu i niczego nie zapisuje.

Administrator (deployer) ma tylko swój klucz w `.env`, a kontrakt nie daje mu żadnych uprawnień
do cudzych kart. Nawet z kopią pliku portfela nie podpisze operacji bez hasła użytkownika.
Do sieci trafia wyłącznie podpisana transakcja; sieć odzyskuje z podpisu nadawcę (`msg.sender`),
a kontrakt sprawdza, czy to właściciel karty.

Migracja starych, jawnych kluczy (te same adresy, więc testowe ETH zostaje):

```bash
npm run -s cli -- wallet import alice wallets/alice.key
npm run -s cli -- wallet import bob wallets/bob.key
npm run -s cli -- wallet import charlie wallets/charlie.key
```

Każde polecenie pyta o nowe hasło użytkownika i po zapisaniu portfela usuwa jawny plik `.key`.

## Aplikacja (CLI)

```bash
npm run -s cli                              # tryb interaktywny: wpisujesz kolejne polecenia, wyjście: exit
npm run -s cli -- show A1                   # albo pojedyncze polecenie
```

W trybie interaktywnym można wkleić kilka poleceń naraz: wykonają się po kolei. Wyjątkiem są
polecenia z podpisem użytkownika (`transfer`, `redeem`, `sign`), bo zatrzymują się na pytaniu o hasło.

Operacje (`src/cards.ts`, `src/signed.ts`):

| Polecenie | Co robi |
|-----------|---------|
| `issue <etykieta> <odbiorca> [--value <PLN>]` | deployer („sklep”) wydaje nową kartę; etykieta (np. `A1`) to skrót do jej uuid |
| `transfer <karta> <od> <do>` | pyta o hasło `<od>`, podpisuje transfer jego portfelem, zapisuje operację z podpisem do `ops/*.json` i wysyła ją do sieci |
| `transfer <karta> <od> <do> --unsigned` | próba transferu bez podpisu `<od>` (`eth_sendTransaction`), RPC odrzuca |
| `redeem <karta> <użytkownik>` | pyta o hasło użytkownika i wykorzystuje kartę |
| `sign transfer <karta> <od> <do> [--nonce N]` | pyta o hasło `<od>` i tylko podpisuje transfer do `ops/*.json`, bez wysyłania |
| `send <plik>` | wysyła podpisaną operację z pliku |
| `replay [plik]` | wysyła ponownie dokładnie tę samą podpisaną operację (domyślnie ostatnią), bez nowego podpisu (T8) |
| `inspect [plik]` | odzyskuje z podpisu adres podpisującego, tak jak sieć ustala `msg.sender` (domyślnie ostatnia operacja) |
| `show <karta>` | aktualny stan karty odczytany z blockchaina |
| `list` | wszystkie etykiety i stan ich kart |
| `compare <karta>` | stan karty odczytany osobno przez RPC 1 i RPC 2 i porównany (T11) |
| `rpc` | stan punktów dostępu RPC (OK / ODŁĄCZONE / NIEDOSTĘPNE) |
| `rpc off <1\|2>` / `rpc on <1\|2>` | odłączenie / przywrócenie RPC w działającej aplikacji (T12) |
| `history <karta>` | chronologiczna historia operacji karty odczytana ze zdarzeń kontraktu (R9) |
| `wallet list` | portfele użytkowników: adres i plik |
| `wallet create <użytkownik>` | nowy klucz zaszyfrowany hasłem użytkownika |
| `wallet import <użytkownik> <plik.key>` | szyfruje istniejący klucz hasłem i usuwa jawny plik |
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
transfer A2 alice bob --unsigned    # REJECTED – brak podpisu Alice (aplikacja nie ma jej klucza), A2 nadal u alice
transfer A2 charlie bob             # hasło Charliego → REJECTED w bloku – NotCardOwner, A2 nadal u alice
transfer A2 alice bob               # hasło Alice → SUCCESS, zapis ops/A2-alice-bob.json, A2 należy do bob
inspect                             # podpisane przez: alice (adres odzyskany z podpisu)
replay                              # T8: REJECTED – powtórka, ta transakcja jest już w bloku (nonce zużyty)
```

Transakcja Charliego trafia do sieci: węzły weryfikują podpis (nadawca = Charlie), a kontrakt
odrzuca ją, bo `msg.sender` nie jest właścicielem (`GiftCards.sol`, `activeOwnedCard`).
Plik `ops/A2-alice-bob.json` zawiera dokładną treść operacji i podpis Alice (bez klucza prywatnego);
`replay` wysyła te same bajty jeszcze raz.

Scenariusz T9:

```
issue A3 alice
transfer A3 alice bob
transfer A3 bob charlie
redeem A3 charlie
history A3                          # 4 wpisy: ISSUE, TRANSFER, TRANSFER, REDEEM; stan: charlie, REDEEMED
```

Historia jest odczytywana z blockchaina, ze zdarzeń `Issued`, `Transferred` i `Redeemed`, które
kontrakt emituje przy każdej udanej operacji. Aplikacja niczego nie zapisuje lokalnie. Każdy wpis
zawiera typ operacji, uuid karty, nadawcę lub poprzedniego właściciela, odbiorcę oraz identyfikator
operacji `<hash transakcji>:<indeks zdarzenia>`, który jest unikalny w całym blockchainie.
Odrzucone próby nie emitują zdarzeń, więc nie ma ich w historii. Wyszukiwanie zaczyna się od bloku
wdrożenia zapisanego w kontrakcie (`deploymentBlock`). Te same zdarzenia widać w explorerze,
w zakładce *Events* kontraktu.

Scenariusz T10 (weryfikacja bez aplikacji):

```
show A3                             # w CLI: charlie (0x…), REDEEMED – zapisz uuid i adres właściciela
exit                                # zamknięcie głównego interfejsu
npm run -s verify-card -- A3        # osobny skrypt: jedno zapytanie eth_call do RPC 2 → charlie, REDEEMED
```

`scripts/verify-card.ts` nie korzysta z kodu aplikacji (`src/`). Wysyła surowe zapytanie JSON-RPC
`eth_call` (`getCard`) do `RPC_URL_2` (Alchemy, inny dostawca niż główne RPC aplikacji) i sam dekoduje odpowiedź.
Etykieta `A3` jest tylko skrótem do uuid z `labels.json`; zamiast niej można podać pełny uuid `0x…`.

**Etherscan, zakładka *Events*** (działa bez weryfikacji kodu): otwórz
`https://sepolia.etherscan.io/address/<adres kontraktu>#events` i znajdź zdarzenia
z `Topic 1` = uuid A3. `Topic 0` mówi, jakie to zdarzenie: `0x9e75fb0f…` = Issued,
`0x7b97c621…` = Transferred, `0xa3364817…` = Redeemed. Ostatnie zdarzenie A3 to `Redeemed` z adresem Charliego, więc karta należy do Charliego
i ma status REDEEMED.

**Bezpośredni odczyt stanu przez RPC** (wprost wymieniony w T10). Zapytanie JSON-RPC `eth_call`
do publicznego węzła Sepolii, z PowerShella, bez kodu aplikacji:

```powershell
$uuid = "0x...uuid A3..."
$body = '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"<adres kontraktu>","data":"0x62bd42db' + $uuid.Substring(2) + '"},"latest"]}'
(Invoke-RestMethod -Uri "https://ethereum-sepolia-rpc.publicnode.com" -Method Post -ContentType "application/json" -Body $body).result
```

`0x62bd42db` to selektor `getCard(bytes32)`. Wynik ma 4 pola po 64 znaki hex: uuid, właściciel
(ostatnie 40 znaków to adres), status (`…01` = REDEEMED, `…00` = ACTIVE) i wartość.

Adresy Alice, Boba i Charliego wypisuje `npm run check`. Oba sposoby spełniają R10: stan jest
odczytywany bezpośrednio z blockchaina przez niezależnych dostawców, bez CLI i bez lokalnej bazy,
której aplikacja nie ma. Po `npm run verify` dostępna jest też zakładka *Read Contract* → `getCard(uuid)`.

Scenariusz T11 (replikacja stanu, co najmniej dwa niezależne źródła):

```
issue A4 alice
transfer A4 alice bob                    # SUCCESS – A4 należy do bob
compare A4                               # RPC 1 (PublicNode) i RPC 2 (Alchemy): bob, ACTIVE → ZGODNE
```

`compare` czyta stan osobno przez każde RPC z `.env` (bez automatycznego przełączania) i porównuje odpowiedzi. To dwóch różnych dostawców,
każdy z własnymi węzłami i własną kopią blockchaina. Stan jest czytany z kontraktu, a aplikacja nie ma
bazy, która mogłaby być źródłem prawdy (R11). Jeśli odpowie mniej niż dwa źródła, wynik to błąd, a nie
„ZGODNE”. Jako trzecie źródło można pokazać Etherscan albo Remix z innym RPC.

Scenariusz T12 (awaria RPC 1 i powrót):

```
rpc                                 # RPC 1 OK, RPC 2 OK
rpc off 1                           # odłączenie RPC 1 – aplikacja nie wysyła do niego żadnych zapytań
transfer A4 bob charlie             # hasło Boba → SUCCESS, „tx wysłana przez RPC 2 (eth-sepolia.g.alchemy.com)”
rpc on 1                            # powrót RPC 1
compare A4                          # RPC 1 (PublicNode) i RPC 2 (Alchemy): charlie, ACTIVE → ZGODNE
```

Aplikacja łączy się z siecią przez dwa punkty dostępu z automatycznym przełączaniem (`fallback`
w `src/chain.ts`). Odłączone RPC nie dostaje żadnego żądania, więc odczyty i transakcje idą przez
RPC 2, a CLI wypisuje, które RPC wysłało transakcję. Po `rpc on 1` RPC 1 (inny dostawca) od razu
pokazuje aktualny stan – bez ręcznej synchronizacji, bo czyta ten sam blockchain. Dodatkowym
niezależnym potwierdzeniem jest link do transakcji w Etherscan (status *Success*, zdarzenie
`Transferred` bob → charlie). Gdy RPC 1 jest odłączone, `compare` pokazuje je jako `ODŁĄCZONE`.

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
