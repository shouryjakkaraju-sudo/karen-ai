#!/usr/bin/env node
/**
 * End-to-end credential test.
 *
 *   npm run firebase:check
 *
 * Checks the service account (Admin SDK), the web API key, the ESP32 account,
 * and the exact write the firmware performs. This is the quickest way to tell
 * whether a "permission denied" comes from credentials, rules or the API key.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDatabaseWithUrl } from "firebase-admin/database";
import { getFirestore } from "firebase-admin/firestore";

const root = process.cwd();
const envPath = path.join(root, ".env.local");
const deviceFile = path.join(root, "secrets", "device.json");
const saPath = path.resolve(
  root,
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH || path.join("secrets", "firebase-service-account.json"),
);

function readEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

if (!existsSync(saPath)) {
  console.error(`Missing service account: ${saPath}`);
  process.exit(1);
}

const serviceAccount = JSON.parse(readFileSync(saPath, "utf8"));
const projectId = serviceAccount.project_id;
const env = readEnv(envPath);
const device = existsSync(deviceFile) ? JSON.parse(readFileSync(deviceFile, "utf8")) : {};

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
const message = (e) => (e instanceof Error ? e.message : String(e));

const app = initializeApp({ credential: cert(serviceAccount), projectId });
const databaseURL = env.FIREBASE_DATABASE_URL || env.NEXT_PUBLIC_FIREBASE_DATABASE_URL || device.databaseURL;
const apiKey = env.NEXT_PUBLIC_FIREBASE_API_KEY;
const deviceId = env.NEXT_PUBLIC_DEVICE_ID || device.deviceId || "karen-01";
const email = device.email;
const password = device.password;

console.log(`Project ${projectId}\n`);

/* 1. Service account */
try {
  const token = await app.options.credential.getAccessToken();
  record("Service account token", Boolean(token.access_token), `client: ${serviceAccount.client_email}`);
} catch (e) {
  record("Service account token", false, message(e));
}

/* 2. Admin SDK: Realtime Database read */
let adminDb = null;
if (databaseURL) {
  adminDb = getDatabaseWithUrl(databaseURL, app);
  try {
    await adminDb.ref(`devices/${deviceId}/latest`).get();
    record("Realtime Database (Admin SDK read)", true, databaseURL);
  } catch (e) {
    record("Realtime Database (Admin SDK read)", false, message(e));
  }

  /* 3. Admin SDK: write + remove a probe (proves the service account can write) */
  try {
    const probe = adminDb.ref(`devices/${deviceId}/_setupCheck`);
    await probe.set({ at: Date.now(), source: "scripts/firebase-check.mjs" });
    await probe.remove();
    record("Realtime Database (Admin SDK write)", true, "wrote and removed devices/…/_setupCheck");
  } catch (e) {
    record("Realtime Database (Admin SDK write)", false, message(e));
  }
} else {
  record("Realtime Database (Admin SDK read)", false, "No database URL in .env.local");
}

/* 4. Firestore Admin SDK */
try {
  const ref = getFirestore(app).collection("health").doc("probe");
  await ref.set({ at: Date.now(), source: "scripts/firebase-check.mjs" });
  await ref.delete();
  record("Firestore (Admin SDK write)", true, "wrote and removed health/probe");
} catch (e) {
  record("Firestore (Admin SDK write)", false, message(e));
}

/* 5. Auth user */
try {
  const users = await getAuth(app).listUsers(10);
  const found = users.users.find((u) => u.email === email);
  record("ESP32 auth user", Boolean(found), found ? `uid ${found.uid}` : `${email} not found — run npm run firebase:setup`);
} catch (e) {
  record("ESP32 auth user", false, message(e));
}

/* 6. The exact sign-in the firmware performs (web API key + email/password). */
let idToken = "";
if (!apiKey) {
  record("ESP32 sign-in (Identity Toolkit)", false, "No NEXT_PUBLIC_FIREBASE_API_KEY in .env.local");
} else if (!email || !password) {
  record("ESP32 sign-in (Identity Toolkit)", false, "No secrets/device.json — run npm run firebase:setup");
} else {
  try {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const data = await res.json();
    if (res.ok && data.idToken) {
      idToken = data.idToken;
      record("ESP32 sign-in (Identity Toolkit)", true, `signed in as ${data.email}`);
    } else {
      const code = data?.error?.message || `HTTP ${res.status}`;
      const hints = {
        OPERATION_NOT_ALLOWED: "enable Email/Password in Authentication > Sign-in method",
        EMAIL_NOT_FOUND: "user does not exist — re-run firebase:setup",
        INVALID_PASSWORD: "password mismatch — re-run firebase:setup",
        INVALID_LOGIN_CREDENTIALS: "password or user mismatch — re-run firebase:setup",
        API_KEY_INVALID: "the web API key is wrong",
        "API key not valid": "the web API key is wrong",
        PERMISSION_DENIED: "the API key is restricted — allow Identity Toolkit or remove key restrictions",
      };
      const hint = Object.entries(hints).find(([key]) => code.includes(key))?.[1] || "";
      record("ESP32 sign-in (Identity Toolkit)", false, `${code}${hint ? ` — ${hint}` : ""}`);
    }
  } catch (e) {
    record("ESP32 sign-in (Identity Toolkit)", false, message(e));
  }
}

const base = (databaseURL || "").replace(/\/$/, "");

/* 7. Rules must block anonymous reads. */
if (base) {
  try {
    const res = await fetch(`${base}/devices/${deviceId}/latest.json`, { cache: "no-store" });
    const blocked = res.status === 401 || res.status === 403;
    record(
      "Rules block anonymous reads",
      blocked,
      blocked ? `HTTP ${res.status} (expected)` : `HTTP ${res.status} — publish firebase/database.rules.json`,
    );
  } catch (e) {
    record("Rules block anonymous reads", false, message(e));
  }
}

/* 8. Rules must allow the device account to write — this is the firmware's PUT. */
if (base && idToken) {
  const url = `${base}/devices/${deviceId}/_check.json?auth=${idToken}&print=silent`;
  try {
    const put = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ph: 6.5, tds: 500, nh3Ratio: 1, nh3Volts: 1, phVolts: 2.5, tdsVolts: 1, ts: Date.now() }),
    });
    if (put.ok) {
      await fetch(url, { method: "DELETE" });
      record("ESP32 device write (rules)", true, "PUT devices/…/_check returned 200");
    } else {
      const body = await put.text();
      const hint =
        put.status === 403
          ? "publish firebase/database.rules.json with this user's UID (npm run firebase:setup)"
          : put.status === 401
            ? "the ID token was rejected"
            : "";
      record("ESP32 device write (rules)", false, `HTTP ${put.status}: ${body.slice(0, 160)}${hint ? ` — ${hint}` : ""}`);
    }
  } catch (e) {
    record("ESP32 device write (rules)", false, message(e));
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("\nFailed:");
  for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
  process.exitCode = 1;
}

process.exit(process.exitCode ?? 0);
