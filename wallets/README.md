Katalog przejściowy: dawniej trzymał jawne klucze użytkowników (`*.key`).

Klucze Alice, Boba i Charliego są teraz w portfelach zaszyfrowanych hasłem, poza projektem
(`~/.giftcards-wallet/<użytkownik>.json`). Jeśli masz tu jeszcze pliki `.key`, zaszyfruj je:

```bash
npm run -s cli -- wallet import alice wallets/alice.key
```

Polecenie pyta o hasło użytkownika, zapisuje zaszyfrowany portfel i usuwa jawny plik.
Szczegóły: sekcja „Klucze użytkowników (R7)” w głównym README.
