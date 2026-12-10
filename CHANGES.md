# Karen AI — changes made in this session

Everything here is a copy of the files that were created or modified in
`karen-ai`. Paths match the project, so you can copy the folder contents
straight over the project root.

> **This zip contains credentials:** `.env.local`, `secrets/firebase-service-account.json`,
> `secrets/device.json`, and `firmware/karen_esp32/secrets.h`. Do not upload or share it.

---

## AI / local model (speed work)

| File | What changed |
| --- | --- |
| `app/api/ai/[...path]/route.ts` | **New.** Server-side proxy to the model server. Browsers can't call `localhost:11434` directly (CORS). Detects Ollama and switches `/v1/chat/completions` to native `/api/chat` with `think:false`. Aborts the upstream call when the browser disconnects. 280 s cap. `x-karen-ai-base` override is loopback-only. |
| `lib/client/ai.ts` | Local URLs now go through `/api/ai`. Sends `think:false` + `reasoning_effort:"low"` (Ollama reads them). Upstream error messages are parsed and shown instead of "fetch failed". |
| `scripts/ai-server.mjs` | **New.** `npm run ai:serve` starts Ollama on `127.0.0.1:11434` with the Intel iGPU enabled, flash attention on, and the model kept in memory for 1 h. Exits quietly if something already answers on the port. |
| `scripts/mock-ai.mjs` | **New.** `npm run ai:mock` serves a fake OpenAI-compatible model on 11434 so the UI can be tested without a real model. |
| `.env.local` | `AI_BASE_URL=http://127.0.0.1:11434/v1` plus Firebase config. |
| `.env.example` | Documented `AI_BASE_URL` / port 11434. |
| `README.md` | Rewritten AI section: `npm run ai:serve`, `think:false`, measured speeds (CPU ~3 tok/s, iGPU ~13.4 tok/s), vision caveats. |

Measured through the proxy on this laptop:

- 18-token answer: **3.7 s** (was ~87 s with thinking on)
- Full milk assessment (99 tokens of JSON): **13.4 s**
- Prompt processing (1043 tokens): **42.7 tokens/s**

## Firebase (service account + ESP32)

| File | What changed |
| --- | --- |
| `lib/server/firebaseAdmin.ts` | Admin SDK init from the service-account JSON, `projectId()`, `getDatabaseWithUrl`, turbopack-safe module paths. |
| `app/api/sensor/route.ts` | Reads `latest` / `history` with the Admin SDK. The browser never touches RTDB directly. |
| `app/api/firebase/health/route.ts` | **New.** Server-side diagnostics for the **/device** page (project, DB URL, token, Firestore). |
| `lib/client/firebase.ts` | Client-side Firebase config helper. |
| `lib/client/useSensor.ts`, `lib/sensorSample.ts` | Sensor hook/sample normalisation used by the dashboard. |
| `app/device/page.tsx` | Setup page: AI connection test, Firebase health checks, saved base URL. |
| `scripts/firebase-setup.mjs` | **New.** Provisions the Firestore `(default)` DB (asia-southeast1), ESP32 email/password user, RTDB rules from `firebase/database.rules.json`. |
| `scripts/firebase-check.mjs` | **New.** 8-point verification: SA token, RTDB read/write, Firestore write, ESP32 sign-in, anonymous blocked, rules write. |
| `scripts/fake-device.mjs` | **New.** `npm run firebase:fake` writes fake readings via the Admin SDK every 2 s (`latest`) / 6 s (`history`). |
| `firebase/database.rules.json` | Locked to the ESP32 UID (`od6LbhkTzef332iH72sPgcpE8PU2`): writes allowed, anonymous denied. |
| `secrets/firebase-service-account.json` | Copy of the downloaded service account. |
| `secrets/device.json` | ESP32 device account created by the setup script. |

## ESP32 firmware

| File | What changed |
| --- | --- |
| `firmware/karen_esp32/karen_esp32.ino` | Firebase Auth email/password sign-in, token refresh, accepts 200/204, 401/403 diagnostics, sensor + LCD + DHT publish loop. |
| `firmware/karen_esp32/secrets.h` | Generated: Wi-Fi (`Creya Lab`), Firebase API key, device email/password, database URL. |
| `firmware/karen_esp32/secrets.example.h` | Template (12:15). |

Compiled successfully — 1,139,381 bytes (86 %) flash, 52,976 bytes (16 %) RAM.
The flashable files are in `build/esp32/`:

```
karen_esp32.ino.bin            1112.8 KB  (app)
karen_esp32.ino.bootloader.bin   24.5 KB
karen_esp32.ino.partitions.bin    3.0 KB
boot_app0.bin                     8.0 KB
flash_args                        0.2 KB
karen_esp32.ino.merged.bin        4.0 MB  (single-image esptool flash)
```

Upload from the project root (board on **COM7**):

```powershell
arduino-cli upload -p COM7 --fqbn esp32:esp32:esp32 `
  --build-path "build\esp32" "firmware\karen_esp32"
```

One-shot alternative:

```powershell
esptool --chip esp32 -p COM7 -b 921600 write_flash 0x0 "build\esp32\karen_esp32.ino.merged.bin"
```

## Build / config

| File | What changed |
| --- | --- |
| `next.config.ts` | `turbopack.root` set so the build stops picking up the parent folder; native-module warnings silenced. |
| `package.json` | New scripts: `firebase:setup`, `firebase:check`, `firebase:fake`, `ai:serve`, `ai:mock`. |
| `package-lock.json` | `firebase-admin` added. |
| `.gitignore` | Ignores `secrets/`, `.env.local`, firmware `secrets.h`, `build/`. |

---

## Quick start

```powershell
npm run ai:serve         # Ollama on 127.0.0.1:11434, iGPU, model stays loaded
npm run dev              # app on http://localhost:3000
npm run firebase:check   # verify Firebase end to end
npm run firebase:fake    # optional fake sensor data
```

Stop `firebase:fake` when the real board is the only source of readings.

## Not included

`node_modules/`, `.next/`, the rest of `build/esp32/` (object files, `.elf`,
`.map`), `tsconfig.tsbuildinfo`, and `next-env.d.ts` are generated and were
left out to keep the zip small.
