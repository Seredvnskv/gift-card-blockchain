# Karty podarunkowe na blockchainie

Projekt zaliczeniowy: Solidity, TypeScript, ethers.js i Ethereum Sepolia. GUI obsługuje R1–R8: wystawianie, odczyt, transfer, wykorzystanie, podpisy i ochronę przed replay. R9–R14 wymagają dalszych prac. [Plan implementacji](docs/plan-implementacji.md).

## Instalacja

Node.js **26.14.0** (plik `.nvmrc`). W katalogu projektu:

```powershell
npm.cmd ci
```

Polecenia są podane dla PowerShell na Windows; na innych systemach użyj `npm` zamiast `npm.cmd`.

## Lokalne demo

```powershell
npm.cmd run gui:demo
```

Otwórz **http://127.0.0.1:3000**. Konta Alice, Bob i Charlie są przygotowane, hasło każdego: **`demo`**. Ten tryb nie wymaga RPC ani faucetu. Stan znika po zatrzymaniu serwera (`Ctrl+C`).

## Uruchomienie na Sepolii

1. Skopiuj `.env.example` do `.env`, jeśli plik `.env` jeszcze nie istnieje. Ustaw `SEPOLIA_RPC_URL_1` na adres HTTPS **Ethereum Sepolia** z Alchemy (chain ID `11155111`).
2. Utwórz brakujące portfele:

   ```powershell
   npm.cmd run setup:wallets
   ```

   Hasło wpisujesz raz na portfel i jest widoczne w terminalu. Istniejące portfele nie są nadpisywane.

3. Ręcznie zasil **każdy z trzech wyświetlonych adresów** testowym ETH, np. z [Google Faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) lub [Sepolia PoW Faucet](https://sepolia-faucet.pk910.de/). Możesz też przelać środki ze swojego portfela Sepolii. Około `0.01` ETH na osobę to praktyczny zapas do prób, zależny od opłat sieci.
4. Uruchom GUI:

   ```powershell
   npm.cmd run gui
   ```

5. Otwórz **http://127.0.0.1:3000**. Wybierz Alice i wpisz hasło. Kliknij **Wdróż pusty kontrakt**, **Wczytaj ostatni z pliku** albo wklej adres i kliknij **Użyj adresu**.

GUI automatycznie wczytuje zaszyfrowane pliki z `wallets/`. Każdy użytkownik wpisuje hasło przed pierwszym podpisaniem w danej sesji. Hasła i odszyfrowane klucze pozostają w pamięci przeglądarki do zablokowania portfeli, odświeżenia lub zamknięcia strony. Zachowaj pliki portfeli i hasła; nie udostępniaj haseł administratorowi ani nie zapisuj ich w `.env`.

Nowe wdrożenia zapisują się w **`state/contracts.json`**. Kontrakt na Sepolii i jego karty pozostają po ponownym uruchomieniu programu. Do kolejnych prób wystarczy nowy identyfikator karty; nowy kontrakt daje pustą przestrzeń testową.

## Testowanie w GUI

Identyfikator karty i użytkownika wybierasz u góry. Każda operacja ma osobną sekcję.

| Punkt | Próba i oczekiwany wynik |
| --- | --- |
| R1 | Wystaw `A1` dla Alice, wartość 250: SUCCESS, ACTIVE. |
| R2 | Odczytaj `A1`: właściciel Alice. |
| R3 | Alice przekazuje `A1` Bobowi: SUCCESS, Bob, ACTIVE. |
| R4 | Charlie próbuje przekazać `A1` sobie: REJECTED, nadal Bob. |
| R5 | Bob wykorzystuje `A1`: SUCCESS, Bob, REDEEMED. |
| R6 | Bob ponawia wykorzystanie i próbuje transferu: oba REJECTED. |
| R7 | Wystaw `A2` dla Alice. Transfer do Boba bez podpisu oraz podpisem Charliego: REJECTED, nadal Alice. Zwykły transfer podpisem Alice: SUCCESS, Bob. |
| R8 | Po poprawnym transferze `A2` kliknij **Wyślij ponownie tę samą transakcję**: REJECTED, nadal Bob, bez kolejnego transferu i opłaty. Nie odświeżaj strony między R7 i R8 — zachowane bajty są w jej pamięci. |

Panel pokazuje stan przed i po próbie, podpis, salda oraz koszty. Odczyt i próba bez podpisu są bezpłatne. Próba **Wyślij cudzym podpisem** jest rzeczywistą transakcją odrzuconą w bloku i pobiera gas od podpisującego. Test replay używa tych samych bajtów, podpisu i nonce, bez ponownego odblokowania portfela.

## Sprawdzenie projektu

```powershell
npm.cmd run check
npm.cmd test
```

Kompilacja i TypeScript są sprawdzane przez `check`; zestaw obejmuje **23 testy lokalne**. Demonstrację na publicznej Sepolii wykonaj osobno przez GUI.

Do wyższych wymagań przygotuj drugi niezależny RPC w `SEPOLIA_RPC_URL_2`. Polecenie `npm.cmd run check:rpc` porównuje finalny blok obu źródeł; GUI obecnie korzysta z RPC nr 1.
