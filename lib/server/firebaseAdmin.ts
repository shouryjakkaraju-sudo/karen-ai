import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { cert, getApps, initializeApp, type App, type ServiceAccount } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDatabaseWithUrl } from "firebase-admin/database";
import { getFirestore } from "firebase-admin/firestore";

/**
 * Server-only Firebase Admin access.
 *
 * The ESP32 and the browser talk to Firebase through the app's API routes, so the
 * database rules can stay locked down. Admin credentials never reach the browser:
 * they come from FIREBASE_SERVICE_ACCOUNT (inline JSON or base64) or a JSON file.
 */

const SA_PATH = path.join(/* turbopackIgnore: true */ process.cwd(), "secrets", "firebase-service-account.json");

/** Service account JSON uses snake_case; the Admin SDK accepts both. */
function normalize(raw: string): ServiceAccount {
  const parsed = JSON.parse(raw) as ServiceAccount & {
    private_key?: string;
    client_email?: string;
    project_id?: string;
  };
  const key = parsed.privateKey ?? parsed.private_key;
  if (key) parsed.privateKey = key.replace(/\\n/g, "\n");
  if (!parsed.projectId && parsed.project_id) parsed.projectId = parsed.project_id;
  if (!parsed.clientEmail && parsed.client_email) parsed.clientEmail = parsed.client_email;
  return parsed;
}

let cachedSA: ServiceAccount | null = null;

function serviceAccount(): ServiceAccount {
  if (cachedSA) return cachedSA;
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (inline) {
    const text = inline.startsWith("{") ? inline : Buffer.from(inline, "base64").toString("utf8");
    cachedSA = normalize(text);
    return cachedSA;
  }

  const file = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim()
    ? path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.FIREBASE_SERVICE_ACCOUNT_PATH.trim())
    : SA_PATH;

  if (!existsSync(file)) {
    throw new Error(
      `Firebase service account not found at ${file}. ` +
        "Run `npm run firebase:setup` or set FIREBASE_SERVICE_ACCOUNT (JSON/base64) / FIREBASE_SERVICE_ACCOUNT_PATH.",
    );
  }

  cachedSA = normalize(readFileSync(file, "utf8"));
  return cachedSA;
}

export const projectId = () => serviceAccount().projectId || "";

export const databaseURL = () =>
  process.env.FIREBASE_DATABASE_URL ||
  process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL ||
  "";

let cached: App | null = null;

export function adminApp(): App {
  if (cached) return cached;
  cached = getApps()[0] ?? initializeApp({ credential: cert(serviceAccount()) });
  return cached;
}

export const adminDb = () => getDatabaseWithUrl(databaseURL(), adminApp());
export const adminFirestore = () => getFirestore(adminApp());
export const adminAuth = () => getAuth(adminApp());

/** Short, safe message for API responses (never leaks the private key). */
export function adminError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  if (/Cloud Firestore API has not been used|firestore\.googleapis\.com.*disabled/i.test(message)) {
    return `${message} — enable the Cloud Firestore API in the Google Cloud console, then create the (default) database.`;
  }
  if (/PERMISSION_DENIED|Missing or insufficient permissions/i.test(message)) {
    return `${message} — check that this service account has the Firebase Admin SDK role and that the Realtime Database URL is correct.`;
  }
  return message;
}
