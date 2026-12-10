#!/usr/bin/env node
/**
 * Fake OpenAI-compatible model server on port 11434.
 *
 * Lets you click through Scan / Ask / the Setup page without loading a real model.
 * Start Ollama on the same port instead when it is ready.
 *
 *   npm run ai:mock                 # http://localhost:11434/v1
 *   npm run ai:mock -- --port 11500
 */
import { createServer } from "node:http";

const args = process.argv.slice(2);
const portFlag = args.indexOf("--port");
const port = Number(portFlag >= 0 ? args[portFlag + 1] : process.env.AI_MOCK_PORT || 11434);
const MODEL = "mock-karen-vl";

const ASSESSMENT = {
  food: "Milk",
  verdict: "suspicious",
  riskScore: 46,
  confidence: "medium",
  summary:
    "This is a mock answer from the local fake model. The photo cannot prove adulteration; these are example observations only.",
  adulterants: [
    { name: "Water", why: "Added water is the most common milk dilution in India.", health: "Lower nutrition; unsafe water can carry germs." },
    { name: "Starch", why: "Starch is added to thicken watered-down milk.", health: "Mostly harmless, but it hides dilution." },
  ],
  homeTests: [
    "Put a drop on a clean glass slide and tilt it: watery milk runs off quickly.",
    "Add a few drops of iodine to a spoon of milk: a blue-black colour suggests starch.",
    "Let it stand for an hour: a watery ring on top suggests added water.",
  ],
  doctor: "If anyone feels unwell after drinking milk from an unknown source, see a doctor and mention what was consumed.",
  report: "Mock report for interface testing. Start Ollama on port 11434 for genuine answers.",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function body(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  const url = (req.url || "/").split("?")[0];
  const send = (status, data) => {
    res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(data));
  };

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type,authorization,x-karen-ai-base",
    });
    return res.end();
  }

  if (req.method === "GET" && /\/v1\/models\/?$/.test(url)) {
    return send(200, {
      object: "list",
      data: [{ id: MODEL, object: "model", created: Math.floor(Date.now() / 1000), owned_by: "mock" }],
    });
  }

  if (req.method === "POST" && /\/v1\/chat\/completions\/?$/.test(url)) {
    let payload = {};
    try {
      payload = JSON.parse(await body(req));
    } catch {
      return send(400, { error: { message: "Request body was not valid JSON." } });
    }

    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const text = messages
      .map((m) => (typeof m.content === "string" ? m.content : (m.content || []).map((p) => p.text || "").join(" ")))
      .join("\n");
    const wantsJson = /JSON object|Assess this food/i.test(text);

    console.log(`${new Date().toLocaleTimeString("en-IN")}  ${wantsJson ? "scan" : "chat"}  ${messages.length} msg`);
    await sleep(1500);

    const content = wantsJson ? JSON.stringify(ASSESSMENT) : "Mock answer: the local AI proxy is working. Start Ollama on port 11434 for genuine answers.";
    return send(200, {
      id: `mock-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: payload.model || MODEL,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: text.length, completion_tokens: content.length, total_tokens: text.length + content.length },
    });
  }

  send(404, { error: { message: `No mock route for ${req.method} ${url}` } });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Mock AI listening on http://localhost:${port}/v1  (model ${MODEL})`);
  console.log("Ctrl+C to stop.");
});
