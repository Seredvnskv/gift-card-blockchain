# GIFTCHAIN

Lokalny system cyfrowych kart podarunkowych. Pozwala wystawiać karty z unikalnym UUID i nominałem w pełnych PLN, odczytywać ich stan, przekazywać je innemu użytkownikowi oraz jednorazowo wykorzystać. Właściciel, nominał i status są przechowywane w smart kontrakcie.

## Co jest zrobione

- Kontrakt `GiftCards.sol` z regułami wystawiania, transferu i wykorzystania kart (R1–R6).
- Interaktywne CLI z użytkownikami Alice, Bob i Charlie oraz podglądem stanu z blockchaina.
- Skrypt lokalnego deploymentu i testy T1–T6 oraz przypadków błędnych.

Testy kontraktu i pełny scenariusz CLI wymagają jeszcze potwierdzenia uruchomieniem.

## Stack

- Node.js 26.14.0 + npm
- Solidity 0.8.28 + Hardhat 3.0.15
- TypeScript 5.9.3 + ethers.js 6.16.0
- Mocha + asercje Node.js

## Uruchomienie

Zainstaluj zależności i skompiluj kontrakt:

```bash
npm ci
npm run compile
```

W terminalu 1 uruchom lokalny blockchain i pozostaw go włączonego:

```bash
npm run node
```

W terminalu 2 wdróż kontrakt i otwórz CLI:

```bash
npm run deploy
npm run cards
```

W CLI wpisz `help`, aby zobaczyć komendy. Na początek:

```text
use Alice
issue Alice 100
```

Skopiuj pełny UUID wypisany po wystawieniu karty do komend `get`, `transfer` i `redeem`. Sesję zamyka `exit`.

Aplikacja korzysta z `http://127.0.0.1:8545`. Adres kontraktu zapisuje się automatycznie w `deployment.local.json`. Po restarcie węzła wykonaj ponownie `npm run deploy`.
