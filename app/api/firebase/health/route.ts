import { NextResponse } from "next/server";
import { adminAuth, adminDb, adminFirestore, adminError, databaseURL, projectId } from "@/lib/server/firebaseAdmin";
import { safeDeviceId } from "@/lib/sensorSample";

export const dynamic = "force-dynamic";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/**
 * Server-side diagnosis for the /device page. Uses the service account, so it can
 * tell the difference between "credentials wrong", "database missing", "rules block
 * the browser" and "rules block the board".
 */
export async function GET(request: Request) {
  const deviceId = safeDeviceId(new URL(request.url).searchParams.get("device"));
  const checks: Check[] = [];
  const dbUrl = databaseURL();

  checks.push({
    name: "Service account",
    ok: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_PATH),
    detail: process.env.FIREBASE_SERVICE_ACCOUNT
      ? "Loaded from FIREBASE_SERVICE_ACCOUNT"
      : process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "secrets/firebase-service-account.json",
  });

  try {
    adminAuth();
    checks.push({ name: "Project", ok: true, detail: projectId() || "unknown" });
  } catch (e) {
    checks.push({ name: "Project", ok: false, detail: adminError(e) });
  }

  checks.push({ name: "Database URL", ok: Boolean(dbUrl), detail: dbUrl || "Not set" });

  if (dbUrl) {
    try {
      await adminDb().ref(`devices/${deviceId}`).limitToFirst(1).get();
      checks.push({ name: "Realtime Database (Admin)", ok: true, detail: `Read devices/${deviceId}` });
    } catch (e) {
      checks.push({ name: "Realtime Database (Admin)", ok: false, detail: adminError(e) });
    }

    try {
      const probe = await fetch(`${dbUrl.replace(/\/$/, "")}/devices/${deviceId}.json`, { cache: "no-store" });
      const blocked = probe.status === 401 || probe.status === 403;
      checks.push({
        name: "Realtime Database (public)",
        ok: blocked,
        detail: blocked
          ? "Rules block anonymous reads (expected)"
          : `Rules allow anonymous reads (HTTP ${probe.status}) — tighten firebase/database.rules.json`,
      });
    } catch (e) {
      checks.push({ name: "Realtime Database (public)", ok: false, detail: adminError(e) });
    }
  }

  try {
    await adminFirestore().collection("health").doc("probe").get();
    checks.push({ name: "Firestore (Admin)", ok: true, detail: "Read health/probe" });
  } catch (e) {
    checks.push({ name: "Firestore (Admin)", ok: false, detail: adminError(e) });
  }

  try {
    const users = await adminAuth().listUsers(1);
    checks.push({
      name: "Authentication (Admin)",
      ok: true,
      detail: `${users.users.length ? "At least one" : "No"} user account(s)`,
    });
  } catch (e) {
    checks.push({ name: "Authentication (Admin)", ok: false, detail: adminError(e) });
  }

  return NextResponse.json({ ok: checks.every((c) => c.ok), deviceId, checks });
}
