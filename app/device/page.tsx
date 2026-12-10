"use client";
import { useEffect, useState } from "react";
import { PageHead } from "@/components/ui";
import { getAiSettings, listModels, saveAiSettings, type AiSettings } from "@/lib/client/ai";
import { DEVICE_ID, hasAccounts, hasDatabase } from "@/lib/client/firebase";
import { useSensor } from "@/lib/client/useSensor";

interface HealthCheck { name: string; ok: boolean; detail: string }

export default function Device() {
  const [ai, setAi] = useState<AiSettings>({ url: "", model: "" });
  const [models, setModels] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [health, setHealth] = useState<HealthCheck[]>([]);
  const [healthError, setHealthError] = useState("");
  const sensor = useSensor();
  useEffect(() => { const id = setTimeout(() => setAi(getAiSettings())); return () => clearTimeout(id); }, []);

  async function checkHealth() {
    try {
      const res = await fetch("/api/firebase/health", { cache: "no-store" });
      const data = (await res.json()) as { checks: HealthCheck[] };
      setHealth(data.checks);
      setHealthError("");
    } catch (e) { setHealthError((e as Error).message); }
  }
  useEffect(() => {
    let alive = true;
    fetch("/api/firebase/health", { cache: "no-store" })
      .then((res) => res.json() as Promise<{ checks: HealthCheck[] }>)
      .then((data) => { if (alive) setHealth(data.checks); })
      .catch((e: Error) => { if (alive) setHealthError(e.message); });
    return () => { alive = false; };
  }, []);

  async function test() {
    saveAiSettings(ai); setMessage("Connecting…"); setModels([]);
    try { const m = await listModels(ai.url); setModels(m); setMessage(`Connected. ${m.length} model(s) found.`); }
    catch (e) { setMessage((e as Error).message); }
  }
  const s = sensor.latest;

  return (
    <>
      <PageHead kicker="06 · Connections" title="Setup">Check the AI, the database and the sensor board.</PageHead>
      <div className="grid">
        <section className="panel stack">
          <h3>Local AI</h3>
          <label className="field">Server address<input value={ai.url} onChange={(e) => setAi({ ...ai, url: e.target.value })} /></label>
          <label className="field">Model ID (blank = first listed)<input value={ai.model} list="models" onChange={(e) => setAi({ ...ai, model: e.target.value })} /></label>
          <datalist id="models">{models.map((m) => <option key={m} value={m} />)}</datalist>
          <button className="pill solid" onClick={test}>Save and test</button>
          {message && <p role="status">{message}</p>}
          {models.length > 0 && <p className="muted">{models.join(", ")}</p>}
          <p className="muted">Ollama (default port 11434): pull the model once, then run the server</p><pre>ollama pull qwen3.5:4b{"\n"}ollama serve</pre>
          <p className="muted">Requests go through this app&apos;s <code>/api/ai</code> proxy, so the model server does not need CORS flags. Photo scans also need the model&apos;s vision component.</p>
        </section>
        <section className="panel stack">
          <h3>Firebase</h3>
          <table><tbody>
            <tr><th>Realtime Database</th><td>{hasDatabase ? "Configured" : "Missing variables"}</td></tr>
            <tr><th>Sign-in and history</th><td>{hasAccounts ? "Configured" : "Missing variables"}</td></tr>
            <tr><th>Device ID</th><td><code>{DEVICE_ID}</code></td></tr>
            <tr><th>Board</th><td>{sensor.online ? "Live" : "No recent data"}{sensor.error && `: ${sensor.error}`}</td></tr>
          </tbody></table>
          <h3>Server checks (service account)</h3>
          {healthError && <p className="error" role="alert">{healthError}</p>}
          {health.length > 0 ? (
            <table><tbody>
              {health.map((c) => (
                <tr key={c.name}>
                  <th>{c.name}</th>
                  <td><span className={`pill status ${c.ok ? "good" : "bad"}`}><i className="dot" />{c.ok ? "OK" : "Problem"}</span> <span className="muted">{c.detail}</span></td>
                </tr>
              ))}
            </tbody></table>
          ) : !healthError && <p className="muted">Checking…</p>}
          <button className="pill" onClick={checkHealth}>Run checks again</button>
          <h3>Raw voltages for calibration</h3>
          <table><tbody>
            <tr><th>pH module</th><td>{s ? `${s.phVolts.toFixed(3)} V` : "—"}</td></tr>
            <tr><th>TDS module</th><td>{s ? `${s.tdsVolts.toFixed(3)} V` : "—"}</td></tr>
            <tr><th>MQ137</th><td>{s ? `${s.nh3Volts.toFixed(3)} V` : "—"}</td></tr>
          </tbody></table>
          {s && !sensor.online && <p className="muted">These are old values.</p>}
        </section>
        <section className="panel">
          <h3>Wiring</h3>
          <table><tbody>
            <tr><th>pH PO</th><td>Divider → GPIO34 (module on 5V)</td></tr>
            <tr><th>TDS A</th><td>GPIO35 (module on 3V3)</td></tr>
            <tr><th>MQ137 AO</th><td>Divider → GPIO32 (module on 5V)</td></tr>
            <tr><th>LCD SDA / SCL</th><td>GPIO21 / GPIO22</td></tr>
          </tbody></table>
          <p className="muted">Divider: 10 kΩ from sensor output to the GPIO, 15 kΩ from the GPIO to ground. Join all grounds. If your LCD backpack pulls SDA and SCL to 5V, add a level shifter.</p>
        </section>
      </div>
    </>
  );
}
