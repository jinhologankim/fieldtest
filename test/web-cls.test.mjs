// Opening the dashboard must not shove the board around while /api/overview arrives (issue #14).
// Drives a headless Chrome over the DevTools protocol with node built-ins only; skips when there is no
// built web/dist or no browser (set CHROME to a chrome or headless_shell binary).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;
const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const CHROME = process.env.CHROME || which("google-chrome") || which("chromium");
const skip = !existsSync(DIST) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

process.env.HOME = mkdtempSync(join(tmpdir(), "uq-cls-home-"));
process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-cls-"));
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { handler } = await import("../lib/web.mjs");
const { createTicket } = await import("../lib/store.mjs");
const { STEPS, completeStep } = await import("../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

let server, base, chrome, ws;
// Set by a test to keep the first /api/overview waiting, so the page can be seen while it loads.
let holdOverview = 0;
let nextId = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((ok, fail) => {
    const id = ++nextId;
    pending.set(id, { ok, fail });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

before(async () => {
  if (skip) return;
  // loop and watch never ran here, so the overview carries the stale-process alerts; QA-0001 waits for a decision.
  createTicket({ id: "QA-0001", status: "awaiting", title: "장바구니 합계가 NaN", severity: "high", screen: "cart", attempt: 1, kind: "defect", track: "fix" });
  createTicket({ id: "QA-0002", status: "fixing", title: "긴 이름이 넘친다", severity: "low", screen: "product", attempt: 1, kind: "defect", track: "fix" });
  const handle = handler();
  server = createServer((req, res) =>
    holdOverview && req.url.startsWith("/api/overview") ? setTimeout(() => handle(req, res), holdOverview) : handle(req, res));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;

  chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "uq-cls-chrome-"))}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((ok, fail) => {
    let err = "";
    chrome.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\S+)/);
      if (m) ok(m[1]);
    });
    chrome.on("exit", (code) => fail(new Error(`브라우저가 끝났다 (${code}): ${err}`)));
  });
  ws = new WebSocket(url);
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.fail(new Error(msg.error.message)) : p.ok(msg.result);
  };
  await new Promise((ok) => (ws.onopen = ok));
});

after(() => {
  ws?.close();
  chrome?.kill();
  server?.close();
});

// Opens path, waits, and returns what expression evaluates to; closes the tab afterwards.
async function evalAfter(path, width, height, ms, expression) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Page.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Page.navigate", { url: base + path }, sessionId);
    await new Promise((ok) => setTimeout(ok, ms));
    const { result } = await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
    return result.value;
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

// Layout-shift score of one fresh load, summed the way CLS counts it (shifts without recent input).
async function clsOf(path, width, height) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Page.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });`,
    }, sessionId);
    await send("Page.navigate", { url: base + path }, sessionId);
    await new Promise((ok) => setTimeout(ok, 2500));
    const { result } = await send("Runtime.evaluate", { expression: "window.__cls" }, sessionId);
    return result.value;
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

for (const [path, width, height] of [["/", 1440, 900], ["/", 390, 844], ["/?v=server", 1440, 900], ["/?v=server", 390, 844]]) {
  test(`opening ${path} at ${width} with alerts barely shifts the page (CLS < 0.02)`, { skip }, async () => {
    const cls = await clsOf(path, width, height);
    assert.ok(cls < 0.02, `CLS ${cls}`);
  });
}

// Before the first overview the server and log screens drew nothing under the header (lumen REVISE ebe8ea2).
for (const path of ["/?v=server", "/?v=log"]) {
  test(`${path} shows a skeleton under the header while /api/overview is loading`, { skip }, async () => {
    holdOverview = 3000;
    try {
      const skeletons = await evalAfter(path, 390, 844, 1500, `document.querySelectorAll("main [data-slot=skeleton]").length`);
      assert.ok(skeletons > 0, `skeletons in main: ${skeletons}`);
    } finally {
      holdOverview = 0;
    }
  });
}
