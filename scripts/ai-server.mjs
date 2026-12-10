#!/usr/bin/env node
/**
 * Fast local AI server for the app.
 *
 * Starts Ollama on 127.0.0.1:11434 (its default port) with the settings that matter
 * on a laptop:
 *   - Intel iGPU (Vulkan) instead of CPU-only: ~4x faster token generation
 *   - model kept in memory for an hour, so the first request is not slow again
 *
 *   npm run ai:serve
 *
 * If Ollama already answers on the port, this exits and leaves it alone.
 */
import { spawn } from "node:child_process";

const host = process.env.AI_BIND || "127.0.0.1:11434";
const port = host.split(":").pop();

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(1000) });
  if (res.ok) {
    console.log(`Ollama is already answering on http://127.0.0.1:${port} — using it.`);
    process.exit(0);
  }
} catch {
  /* port is free */
}

const env = {
  ...process.env,
  OLLAMA_HOST: `http://${host}`,
  OLLAMA_IGPU_ENABLE: "1",
  OLLAMA_FLASH_ATTENTION: "1",
  OLLAMA_KEEP_ALIVE: process.env.OLLAMA_KEEP_ALIVE || "1h",
};

console.log(`Starting Ollama on http://${host} (Intel GPU, model kept in memory).`);
const child = spawn("ollama", ["serve"], { stdio: "inherit", env, shell: process.platform === "win32" });
child.on("error", (e) => {
  console.error(e.message);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 0));
