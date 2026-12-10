#!/usr/bin/env node
/**
 * Fake ESP32 for UI testing.
 *
 *   npm run firebase:fake            # writes every 2 s with a slow drift
 *   npm run firebase:fake -- --once  # one sample and exit
 *
 * Writes to devices/<DEVICE_ID>/latest + history through a real service-account
 * database connection, exactly like the firmware. Ctrl+C to stop.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { cert, initializeApp } from "firebase-admin/app";
import { getDatabaseWithUrl } from "firebase-admin/database";

const root = process.cwd();
const envPath = path.join(root, ".env.local");
const env = {};
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const saPath = path.resolve(root, process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "secrets/firebase-service-account.json");
if (!existsSync(saPath)) {
  console.error(`Missing service account: ${saPath}`);
  process.exit(1);
}

const sa = JSON.parse(readFileSync(saPath, "utf8"));
const app = initializeApp({ credential: cert(sa), projectId: sa.project_id });
const url = env.FIREBASE_DATABASE_URL || env.NEXT_PUBLIC_FIREBASE_DATABASE_URL;
const deviceId = env.NEXT_PUBLIC_DEVICE_ID || "karen-01";
const db = getDatabaseWithUrl(url, app);
const latest = db.ref(`devices/${deviceId}/latest`);
const history = db.ref(`devices/${deviceId}/history`);

const once = process.argv.includes("--once");

function sample(i) {
  const wave = (period, phase = 0) => Math.sin(i / period + phase);
  return {
    ph: Number((6.62 + wave(9) * 0.09 + wave(3, 1) * 0.02).toFixed(2)),
    tds: Math.round(528 + wave(11, 2) * 26 + wave(4) * 6),
    nh3Ratio: Number((0.95 + wave(7, 1) * 0.05).toFixed(3)),
    nh3Volts: Number((0.88 + wave(7, 1) * 0.02).toFixed(3)),
    phVolts: Number((2.57 + wave(9) * 0.01).toFixed(3)),
    tdsVolts: Number((1.22 + wave(11, 2) * 0.01).toFixed(3)),
    warmedUp: true,
    ts: Date.now(),
  };
}

if (once) {
  await latest.set(sample(0));
  await history.push(sample(0));
  console.log("wrote one fake sample for", deviceId);
  process.exit(0);
}

// Pre-fill the trend so the UI has a history immediately.
let n = 0;
for (let back = 30; back > 0; back -= 1) {
  const row = sample(n - back);
  row.ts = Date.now() - back * 30000;
  await history.push(row);
}

let tick = 0;
console.log(`Fake device ${deviceId} -> ${url}`);
console.log("Writing latest every 2 s, history every 6 s. Ctrl+C to stop.");

const timer = setInterval(async () => {
  try {
    const row = sample(n++);
    await latest.set(row);
    if (tick++ % 3 === 0) await history.push(row);
    console.log(
      new Date().toLocaleTimeString("en-IN"),
      `pH ${row.ph}  TDS ${row.tds} ppm  Rs/R0 ${row.nh3Ratio}`,
    );
  } catch (e) {
    console.error("write failed:", e.message);
  }
}, 2000);

process.on("SIGINT", () => {
  clearInterval(timer);
  console.log("\nstopped");
  process.exit(0);
});
