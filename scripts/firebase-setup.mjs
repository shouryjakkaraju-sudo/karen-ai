#!/usr/bin/env node
/**
 * One-shot Firebase provisioning with the service account from Google Cloud.
 *
 *   npm run firebase:setup -- --wifi-ssid "MyWiFi" --wifi-password "secret"
 *
 * It will:
 *   1. verify the service account and project
 *   2. find or create the web app and copy its config into .env.local
 *   3. find (or create) the Realtime Database and its URL
 *   4. create/reuse the ESP32 email+password account
 *   5. write firebase/database.rules.json with that account's real UID and deploy it
 *   6. deploy firebase/firestore.rules
 *   7. write firmware/karen_esp32/secrets.h and secrets/device.json
 *
 * Re-running it is safe: existing users, apps and settings are reused.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDatabaseWithUrl } from "firebase-admin/database";
import { getSecurityRules } from "firebase-admin/security-rules";

const root = process.cwd();
const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const secretDir = path.join(root, "secrets");
const saPath = path.resolve(
  root,
  flag("service-account") || process.env.FIREBASE_SERVICE_ACCOUNT_PATH || path.join("secrets", "firebase-service-account.json"),
);
const envPath = path.join(root, ".env.local");
const firmwareSecrets = path.join(root, "firmware", "karen_esp32", "secrets.h");
const deviceFile = path.join(secretDir, "device.json");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function step(text) {
  console.log(`\n== ${text}`);
}
function note(text) {
  console.log(`   ${text}`);
}

/* ---------------------------------------------------------------- env files */

function readEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function mergeEnv(file, values) {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  const seen = new Set();
  const merged = lines.map((line) => {
    const m = /^\s*([A-Za-z0-9_]+)\s*=/.exec(line);
    if (!m || !(m[1] in values)) return line;
    seen.add(m[1]);
    return `${m[1]}=${values[m[1]]}`;
  });
  for (const [key, value] of Object.entries(values)) {
    if (!seen.has(key)) merged.push(`${key}=${value}`);
  }
  writeFileSync(file, `${merged.join("\n").replace(/\n+$/, "")}\n`, "utf8");
}

function cpp(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/* ------------------------------------------------------------------ helpers */

let bearer = "";

async function token() {
  if (!bearer) {
    const result = await app.options.credential.getAccessToken();
    bearer = result.access_token;
  }
  return bearer;
}

async function api(url, { method = "GET", body, auth = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth) headers.Authorization = `Bearer ${await token()}`;

  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message = typeof data === "string" ? data : data?.error?.message || JSON.stringify(data);
    const error = new Error(`${method} ${url} -> ${res.status}: ${message}`);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

const enabled = new Set();
async function enableApi(service) {
  if (enabled.has(service)) return;
  try {
    await api(`https://serviceusage.googleapis.com/v1/projects/${projectId}/services/${service}:enable`, {
      method: "POST",
      body: {},
    });
    note(`enabled API ${service}`);
  } catch (e) {
    if (e.status === 409 || /already enabled/i.test(e.message)) {
      note(`API ${service} already enabled`);
    } else {
      note(`could not enable ${service} (${e.status || e.message})`);
    }
  }
  enabled.add(service);
}


/* ------------------------------------------------------------------- script */

if (!existsSync(saPath)) {
  console.error(`Service account JSON not found: ${saPath}`);
  console.error("Put it in secrets/firebase-service-account.json or pass --service-account <path>.");
  process.exit(1);
}

mkdirSync(secretDir, { recursive: true });
if (path.resolve(saPath) !== path.resolve(secretDir, "firebase-service-account.json")) {
  copyFileSync(saPath, path.join(secretDir, "firebase-service-account.json"));
}

const serviceAccount = JSON.parse(readFileSync(saPath, "utf8"));
const projectId = serviceAccount.project_id;
if (!projectId) {
  console.error("The service account JSON has no project_id.");
  process.exit(1);
}

const app = initializeApp({ credential: cert(serviceAccount), projectId });
const dbInstanceId = `${projectId}-default-rtdb`;

step(`Firebase project ${projectId}`);
note(`service account: ${serviceAccount.client_email}`);

try {
  const project = await api(`https://firebase.googleapis.com/v1beta1/projects/${projectId}`);
  note(`project state: ${project.state || "UNKNOWN"} (${project.displayName || projectId})`);
} catch (e) {
  console.error(`\nThe service account cannot open project ${projectId}.`);
  console.error(e.message);
  console.error("\nFix: in Google Cloud IAM give the account a role with Firebase admin rights");
  console.error("(Firebase Admin SDK Administrator Service Agent, or Editor/Owner for this project).");
  process.exit(1);
}

for (const service of [
  "firebase.googleapis.com",
  "firebasedatabase.googleapis.com",
  "firebaserules.googleapis.com",
  "firestore.googleapis.com",
  "identitytoolkit.googleapis.com",
]) {
  await enableApi(service);
}

/* ---------------------------------------------------------------- web app */

step("Web app configuration");
let webApp;
try {
  const list = await api(`https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps`);
  webApp = list.apps?.[0];
  if (webApp) note(`using existing web app ${webApp.appId} (${webApp.displayName || "unnamed"})`);
} catch (e) {
  note(`could not list web apps: ${e.message}`);
}

if (!webApp) {
  try {
    const op = await api(`https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps`, {
      method: "POST",
      body: { displayName: "Karen AI" },
    });
    for (let i = 0; i < 30; i += 1) {
      const current = await api(`https://firebase.googleapis.com/v1beta1/${op.name}`);
      if (current.done) {
        webApp = { appId: current.response?.appId, displayName: "Karen AI" };
        break;
      }
      await sleep(1000);
    }
    if (webApp) note(`created web app ${webApp.appId}`);
  } catch (e) {
    note(`could not create web app: ${e.message}`);
  }
}

let webConfig = {};
if (webApp?.appId) {
  try {
    const config = await api(`https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps/${webApp.appId}/config`);
    if (config.fileContents) {
      const start = config.fileContents.indexOf("{");
      const end = config.fileContents.lastIndexOf("}");
      webConfig = JSON.parse(config.fileContents.slice(start, end + 1));
    } else {
      webConfig = config;
    }
    note("read the web app config (apiKey, authDomain, appId)");
  } catch (e) {
    note(`could not read web app config: ${e.message}`);
  }
}

if (!webConfig.apiKey) {
  console.error("\nNo web API key found. Create a Web app in the Firebase console, then re-run.");
}

/* --------------------------------------------------------------- database */

step("Realtime Database");
let databaseURL =
  process.env.FIREBASE_DATABASE_URL || process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL || "";

try {
  const list = await api(`https://firebasedatabase.googleapis.com/v1beta/projects/${projectId}/locations/-/instances`);
  const instances = list.instances || [];
  const chosen = instances.find((i) => i.type === "DEFAULT_DATABASE") || instances[0];
  if (chosen) {
    databaseURL = chosen.databaseUrl;
    note(`instance ${chosen.name.split("/").pop()} (${chosen.state})`);
  } else {
    note("no database instance yet — creating the default one");
    const region = flag("region") || process.env.FIREBASE_DB_REGION || "asia-southeast1";
    await api(
      `https://firebasedatabase.googleapis.com/v1beta/projects/${projectId}/locations/${region}/instances?databaseId=${dbInstanceId}`,
      { method: "POST", body: { type: "DEFAULT_DATABASE" } },
    );
    for (let i = 0; i < 60; i += 1) {
      try {
        const instance = await api(
          `https://firebasedatabase.googleapis.com/v1beta/projects/${projectId}/locations/${region}/instances/${dbInstanceId}`,
        );
        if (instance.state === "ACTIVE") {
          databaseURL = instance.databaseUrl;
          note(`created ${dbInstanceId} in ${region}`);
          break;
        }
      } catch {
        /* still provisioning */
      }
      await sleep(2000);
    }
    if (!databaseURL) note(`database creation is still running; check the console (region ${region})`);
  }
} catch (e) {
  note(`could not inspect the Realtime Database: ${e.message}`);
}

if (!databaseURL) {
  databaseURL = `https://${dbInstanceId}.firebaseio.com`;
  note(`falling back to ${databaseURL} (region-specific URL is in the console)`);
}

/* ------------------------------------------------------------ device login */

const env = readEnv(envPath);
const deviceId = flag("device-id") || env.NEXT_PUBLIC_DEVICE_ID || "karen-01";
const existingDevice = existsSync(deviceFile) ? JSON.parse(readFileSync(deviceFile, "utf8")) : {};
const deviceEmail =
  flag("device-email") || existingDevice.email || process.env.DEVICE_EMAIL || `esp32@${projectId}.firebaseapp.com`;

let devicePassword =
  flag("device-password") || existingDevice.password || process.env.DEVICE_PASSWORD || randomBytes(12).toString("base64url");

step(`ESP32 account (${deviceEmail})`);
let deviceUid = "";
try {
  const user = await getAuth(app).getUserByEmail(deviceEmail);
  deviceUid = user.uid;
  await getAuth(app).updateUser(user.uid, { password: devicePassword, displayName: "ESP32 sensor" });
  note(`reused user ${user.uid} and reset its password to the one in secrets.h`);
} catch (e) {
  if (e.code === "auth/user-not-found") {
    const user = await getAuth(app).createUser({ email: deviceEmail, password: devicePassword, displayName: "ESP32 sensor" });
    deviceUid = user.uid;
    note(`created user ${user.uid}`);
  } else {
    console.error(`Could not create the device account: ${e.message}`);
    process.exit(1);
  }
}

writeFileSync(
  deviceFile,
  `${JSON.stringify({ email: deviceEmail, password: devicePassword, uid: deviceUid, deviceId, databaseURL }, null, 2)}\n`,
  "utf8",
);

/* ------------------------------------------------------------------- rules */

step("Security rules");
const databaseRules = {
  rules: {
    ".read": false,
    ".write": false,
    devices: {
      $deviceId: {
        ".read": false,
        ".write": `auth != null && auth.uid === '${deviceUid}'`,
      },
    },
  },
};
writeFileSync(path.join(root, "firebase", "database.rules.json"), `${JSON.stringify(databaseRules, null, 2)}\n`, "utf8");

try {
  const rulesRes = await fetch(`${databaseURL.replace(/\/$/, "")}/.settings/rules.json?access_token=${await token()}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(databaseRules),
    signal: AbortSignal.timeout(20000),
  });
  if (!rulesRes.ok) throw new Error(`HTTP ${rulesRes.status}: ${(await rulesRes.text()).slice(0, 200)}`);
  note("deployed Realtime Database rules");
} catch (e) {
  console.error(`Realtime Database rules were NOT deployed: ${e.message}`);
  console.error("Paste firebase/database.rules.json into the console (Realtime Database > Rules).");
}

try {
  const source = readFileSync(path.join(root, "firebase", "firestore.rules"), "utf8");
  await getSecurityRules(app).releaseFirestoreRulesetFromSource(source);
  note("deployed Firestore rules");
} catch (e) {
  console.error(`Firestore rules were NOT deployed: ${e.message}`);
}

/* -------------------------------------------------------------- env + files */

step("Writing .env.local");
mergeEnv(envPath, {
  NEXT_PUBLIC_FIREBASE_API_KEY: webConfig.apiKey || "",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: webConfig.authDomain || `${projectId}.firebaseapp.com`,
  NEXT_PUBLIC_FIREBASE_DATABASE_URL: databaseURL,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  NEXT_PUBLIC_FIREBASE_APP_ID: webConfig.appId || "",
  NEXT_PUBLIC_DEVICE_ID: deviceId,
  FIREBASE_DATABASE_URL: databaseURL,
  FIREBASE_SERVICE_ACCOUNT_PATH: "./secrets/firebase-service-account.json",
});
note(envPath);

const previousSecrets = existsSync(firmwareSecrets) ? readFileSync(firmwareSecrets, "utf8") : "";
const defined = (name) => previousSecrets.match(new RegExp(`#define\\s+${name}\\s+"([^"]*)"`))?.[1] || "";
const wifiSsid = flag("wifi-ssid") || defined("WIFI_SSID") || "your-wifi";
const wifiPassword = flag("wifi-password") || defined("WIFI_PASSWORD") || "your-wifi-password";

step("Writing ESP32 credentials");
writeFileSync(
  firmwareSecrets,
  `// Generated by scripts/firebase-setup.mjs. Never commit this file.
#pragma once
#define WIFI_SSID        "${cpp(wifiSsid)}"          // 2.4 GHz network
#define WIFI_PASSWORD    "${cpp(wifiPassword)}"
#define FIREBASE_API_KEY "${cpp(webConfig.apiKey || "")}"
#define DATABASE_URL     "${cpp(databaseURL)}"  // no trailing slash
#define DEVICE_EMAIL     "${cpp(deviceEmail)}"
#define DEVICE_PASSWORD  "${cpp(devicePassword)}"
#define DEVICE_ID        "${cpp(deviceId)}"
`,
  "utf8",
);
note(firmwareSecrets);

/* ---------------------------------------------------------------- Firestore */

step("Firestore database");
try {
  const existing = await api(`https://firestore.googleapis.com/v1/projects/${projectId}/databases`);
  if ((existing.databases || []).length > 0) {
    note(`existing database: ${existing.databases[0].name.split("/").pop()} (${existing.databases[0].locationId})`);
  } else {
    const location = flag("firestore-location") || process.env.FIRESTORE_LOCATION || "asia-southeast1";
    const op = await api(`https://firestore.googleapis.com/v1/projects/${projectId}/databases?databaseId=(default)`, {
      method: "POST",
      body: { locationId: location, type: "FIRESTORE_NATIVE" },
    });
    let created = false;
    for (let i = 0; i < 60 && !created; i += 1) {
      if (op.done) {
        created = true;
        break;
      }
      await sleep(2000);
      const current = await api(`https://firestore.googleapis.com/v1/${op.name}`);
      if (current.done) created = true;
    }
    note(created ? `created the (default) Firestore database in ${location}` : `Firestore creation started in ${location}; it finishes in a minute or two`);
  }
} catch (e) {
  note(`could not prepare Firestore: ${e.message}`);
  note("Create it in the console: Firestore Database > Create database");
}

/* ------------------------------------------------------------------ summary */

step("Done");
console.log(`
Device ID       : ${deviceId}
Database URL    : ${databaseURL}
Web API key     : ${webConfig.apiKey ? `${webConfig.apiKey.slice(0, 8)}…` : "MISSING"}
Device UID      : ${deviceUid}

Now run:  npm run firebase:check

Still manual in the Firebase console (Google sign-in needs an OAuth client):
  Authentication > Sign-in method  ->  enable Google
  Authentication > Settings > Authorized domains  ->  add your Vercel domain
  Authentication > Sign-in method  ->  Email/Password must be enabled for the ESP32

For Vercel, add FIREBASE_SERVICE_ACCOUNT (base64 of secrets/firebase-service-account.json):
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("secrets/firebase-service-account.json"))
`);

// Fail loudly if the Admin SDK itself cannot reach the database.
try {
  await getDatabaseWithUrl(databaseURL, app).ref(`devices/${deviceId}/latest`).get();
  note("Admin SDK database check: OK");
} catch (e) {
  console.error(`\nAdmin SDK database check FAILED: ${e.message}`);
  console.error("Check the database URL and that the service account has Firebase admin rights.");
  process.exitCode = 1;
}

process.exit(process.exitCode ?? 0);
