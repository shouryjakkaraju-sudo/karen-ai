# Karen AI

Food adulteration screening: AI photo/description checks for any food, plus live milk sensors.

`ESP32 (pH, TDS, MQ137, LCD) → Firebase Realtime Database → web app (Vercel) → Qwen 3.5 4B on your PC (Ollama, port 11434)`

> A screening aid, not a laboratory. It cannot prove adulteration.

## 1. Run it (Windows PowerShell)

```powershell
npm install
Copy-Item .env.example .env.local   # skip if you already have .env.local; add the new variables to it
npm run dev                         # http://localhost:3000
```

## 2. Local AI (Ollama on port 11434)

The app talks to **Ollama's** OpenAI-compatible API on its default port. The model is `qwen3.5:4b`, with thinking turned off.

```powershell
ollama pull qwen3.5:4b   # once, downloads the model
npm run ai:serve         # Ollama on 127.0.0.1:11434, Intel GPU, model kept in memory
```

If Ollama is already installed and running as a service, `npm run ai:serve` sees it on port 11434 and leaves it alone. You can also just use `ollama serve`.

- The browser calls this app's **`/api/ai` proxy**, which forwards to `AI_BASE_URL` (default `http://127.0.0.1:11434/v1`). The model server does **not** need CORS flags or an API key.
- The proxy detects Ollama and switches to its native `/api/chat` with `think:false`. Without that, Qwen spends minutes on hidden reasoning and returns nothing until it finishes. Thinking is off by default; set `AI_THINKING=1` to keep reasoning.
- Measured on this laptop: CPU-only ~3.0 tokens/s; Intel iGPU ~13.4 tokens/s. Long prompts process at ~40 tokens/s.
- The proxy and the Next.js server must run on the same PC as Ollama. On the Vercel site the proxy cannot reach your computer, so Scan and chat only work locally.
- Change the address with `AI_BASE_URL` in `.env.local`, or per browser from the **/device** page (loopback addresses only).
- No real model yet? `npm run ai:mock` serves a fake model on 11434 so the pages can be tested. Stop Ollama first, since both use the same port.
- Photo scans need the vision component loaded. A 4B model will make mistakes, especially in Hindi and Telugu: test it.
- Check the connection on the **/device** page.

## 3. Firebase (service account)

The app uses a **service account** so the browser never needs public database access. The browser
calls `/api/sensor`, and that route reads Firebase with the Admin SDK. The ESP32 writes directly to
the Realtime Database with its own (email/password) account.

1. Google Cloud console > **IAM & Admin > Service accounts**: create a key (JSON) for an account with
   *Firebase Admin SDK Administrator Service Agent* (or Editor) on the project.
2. Save it as `secrets/firebase-service-account.json` (already ignored by git).
3. Run the setup once:

   ```powershell
   npm run firebase:setup -- --wifi-ssid "your-2.4ghz-wifi" --wifi-password "your-password"
   ```

   It finds the project, web app, API key and database URL, adds the ESP32 user, writes
   `firebase/database.rules.json` with that user's real UID, deploys the database + Firestore rules,
   fills `.env.local`, and generates `firmware/karen_esp32/secrets.h`.
4. Check everything end to end:

   ```powershell
   npm run firebase:check
   ```

   This tests the service account, the web API key, the ESP32 sign-in and the exact write the board
   does. If something prints *permission denied*, this tells you which part: credentials, rules or the
   API key.

Manual steps that need the console (queued outside the API):

- **Authentication > Sign-in method**: enable **Google** (for saved history) and **Email/Password**
  (for the ESP32).
- **Authentication > Settings > Authorized domains**: add your Vercel domain.

Rules now point at the ESP32 user's UID, written by the script. Anonymous reads and writes are denied
on purpose — the web app reads through its own server, so it needs no public access. Re-run
`npm run firebase:setup` after creating the device user in a new project.

## 4. ESP32

1. `npm run firebase:setup` already wrote `firmware/karen_esp32/secrets.h` (Wi-Fi, API key, database
   URL, device account). Edit that file if your Wi-Fi changes.
2. Arduino IDE: install the ESP32 board package, **LiquidCrystal I2C** and **ArduinoJson**. Upload.
3. Wiring is at the top of the sketch and on /device. Check each analog output with a multimeter before connecting it: GPIO pins must not exceed 3.3 V.

The serial monitor prints `[auth] signed in` and `[db]` errors. A 403 means the rules do not list this
device user — re-run `npm run firebase:setup`. A 401 means the token expired and the board will sign in
again by itself. `OPERATION_NOT_ALLOWED` means Email/Password is disabled in the console.

### Calibrate
- **pH:** put the probe in pH 7 buffer, note `phVolts` (Serial Monitor or /device), repeat in pH 4. Enter both in `PH7_VOLTS` and `PH4_VOLTS`. If your buffer is 6.86 or 4.01, adjust the formula to those values.
- **TDS:** the common analog module reads up to 1000 ppm. Use 1 part milk + 4 parts distilled water. If it still reads near 950 or more, dilute further and save a new reference. Check the module with a known standard solution. Milk is not what it was designed for, so treat values as comparative.
- **Temperature:** there is no temperature probe. Set `WATER_TEMP_C`, and test samples at the same temperature.
- **MQ137:** give a new sensor a long burn-in (see its datasheet). At each power-up, keep it in clean air until warm-up ends. The value is relative Rs/R0, not ppm. For repeatable results, set `MQ_CLEAN_VOLTS` to a measured value.

### Reference and thresholds
On **/lab**, save readings from milk you know is pure. The reference is stored in that browser. The tolerances in `lib/sensorRules.ts` are starting guesses: test pure and deliberately altered samples (never drink them), then tune. The LCD shows readings and connection status; the verdict appears in the web app.

## 5. Vercel

Push to GitHub, import into Vercel, add every variable from `.env.local` under Settings > Environment Variables, and deploy. Redeploy after changing a variable. In Firebase > Authentication > Settings > **Authorized domains**, add your `.vercel.app` domain.

Vercel has no `secrets/` folder, so instead of `FIREBASE_SERVICE_ACCOUNT_PATH` add
**`FIREBASE_SERVICE_ACCOUNT`** = the base64 of the service account JSON:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("secrets/firebase-service-account.json"))
```

Never add the service account as a `NEXT_PUBLIC_` variable; those are public.

## Notes
- Check every entry in `lib/data/homeTests.ts` against the official FSSAI DART booklet before publishing.
- Hindi and Telugu reports use browser print instead of the PDF generator.
