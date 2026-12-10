import type { SensorSample } from "./types";

export const SENSOR_KEYS = ["ph", "tds", "nh3Ratio", "nh3Volts", "phVolts", "tdsVolts", "ts"] as const;

/** Accepts whatever Firebase returns and keeps only complete, finite samples. */
export function parseSample(v: unknown): SensorSample | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object") return null;
  if (!SENSOR_KEYS.every((k) => typeof o[k] === "number" && Number.isFinite(o[k]))) return null;
  return { ...(o as unknown as SensorSample), warmedUp: o.warmedUp === true };
}

export const DEFAULT_DEVICE_ID = process.env.NEXT_PUBLIC_DEVICE_ID || "karen-01";

/** Device IDs become Realtime Database paths, so keep them to a safe alphabet. */
export function safeDeviceId(id: string | null): string {
  const value = id?.trim() || DEFAULT_DEVICE_ID;
  return /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : DEFAULT_DEVICE_ID;
}

/** Shape returned by GET /api/sensor. */
export interface SensorResponse {
  ok: boolean;
  deviceId: string;
  serverTime: number;
  latest: SensorSample | null;
  trail: SensorSample[];
  error?: string;
}
