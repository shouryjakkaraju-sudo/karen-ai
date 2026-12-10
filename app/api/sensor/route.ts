import { NextResponse } from "next/server";
import { adminDb, adminError } from "@/lib/server/firebaseAdmin";
import { parseSample, safeDeviceId, type SensorResponse } from "@/lib/sensorSample";
import type { SensorSample } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Reads the ESP32 data with the Admin SDK, which bypasses Realtime Database rules.
 * That is what removes the old "permission denied" errors: the browser no longer
 * needs public read access, and the firmware only needs its own write access.
 */
export async function GET(request: Request) {
  const deviceId = safeDeviceId(new URL(request.url).searchParams.get("device"));

  try {
    const db = adminDb();
    const [latestSnap, historySnap] = await Promise.all([
      db.ref(`devices/${deviceId}/latest`).get(),
      db.ref(`devices/${deviceId}/history`).limitToLast(60).get(),
    ]);

    const latest = parseSample(latestSnap.val());
    const trail: SensorSample[] = [];
    historySnap.forEach((child) => {
      const sample = parseSample(child.val());
      if (sample) trail.push(sample);
    });

    return NextResponse.json<SensorResponse>({
      ok: true,
      deviceId,
      serverTime: Date.now(),
      latest,
      trail,
    });
  } catch (e) {
    return NextResponse.json<SensorResponse>({
      ok: false,
      deviceId,
      serverTime: Date.now(),
      latest: null,
      trail: [],
      error: adminError(e),
    });
  }
}
