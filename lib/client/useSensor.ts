"use client";
import { useEffect, useState } from "react";
import { DEVICE_ID, hasDatabase } from "./firebase";
import { parseSample, type SensorResponse } from "../sensorSample";
import type { SensorSample } from "../types";

const POLL_MS = 3000;
const STALE_MS = 15000;

/**
 * The browser asks this app's own API route, which reads Firebase with the server
 * service account. No browser-side Realtime Database rules are involved, so a
 * locked-down database can no longer produce "permission denied" here.
 */
export function useSensor() {
  const [latest, setLatest] = useState<SensorSample | null>(null);
  const [trail, setTrail] = useState<SensorSample[]>([]);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!hasDatabase) return;
    let stopped = false;

    async function poll() {
      try {
        const res = await fetch(`/api/sensor?device=${encodeURIComponent(DEVICE_ID)}`, { cache: "no-store" });
        const data = (await res.json()) as SensorResponse;
        if (stopped) return;
        if (!data.ok) {
          setError(data.error || `Sensor API returned HTTP ${res.status}`);
          return;
        }
        setError("");
        setLatest(parseSample(data.latest));
        setTrail(data.trail.map((row) => parseSample(row)).filter((row): row is SensorSample => row !== null));
        setOffset(data.serverTime - Date.now());
        setReady(true);
      } catch (e) {
        if (!stopped) setError((e as Error).message);
      }
    }

    void poll();
    const pollTimer = setInterval(poll, POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stopped = true;
      clearInterval(pollTimer);
      clearInterval(clock);
    };
  }, []);

  const online = Boolean(latest && now && now + offset - latest.ts < STALE_MS);
  return { latest, trail, error, online, ready, configured: hasDatabase };
}
