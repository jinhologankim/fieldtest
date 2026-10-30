// Opening the dashboard must not shove the board around while /api/overview arrives (issue #14).
// Drives a headless Chrome over the DevTools protocol with node built-ins only; skips when there is no
// built web/dist or no browser (set CHROME to a chrome or headless_shell binary).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
const { createTicket, ticketDir } = await import("../lib/store.mjs");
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
    chrome.on("error", fail); // a missing binary emits "error", not "exit" (#87)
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
}, { timeout: 60_000 });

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

// The top tabs (#56): a 0 count used to leave its badge slot as a gap only 수정·추가 had, so the labels sat
// 51/51/26px apart. The labels must sit evenly apart, and a count that appears must not move any tab.
const TAB_LABELS = `[...document.querySelector("header [role=tablist]").querySelectorAll("[role=tab]")].map((tab) => {
  const range = document.createRange();
  range.selectNodeContents([...tab.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()));
  const label = range.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  return { text: tab.textContent, left: label.left, right: label.right, tabLeft: box.left, tabWidth: box.width };
})`;

// Opens path in a tab that stays open; ev evaluates an expression in it.
async function openTab(path, width, height) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__shifts = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shifts.push([e.startTime, e.value]); }).observe({ type: "layout-shift", buffered: true });`,
  }, sessionId);
  await send("Page.navigate", { url: base + path }, sessionId);
  const ev = async (expression) =>
    (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
  return { ev, close: () => send("Target.closeTarget", { targetId }) };
}

async function until(ev, expression, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((ok) => setTimeout(ok, 100))) {
    if (await ev(expression)) return;
  }
  assert.fail(`기다려도 참이 안 됨: ${expression}`);
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`the top tab labels at ${width} sit evenly apart (gaps within 2px)`, { skip }, async () => {
    const tab = await openTab("/", width, height);
    try {
      await until(tab.ev, `document.querySelectorAll("header [role=tab]").length === 4`);
      await new Promise((ok) => setTimeout(ok, 1000));
      const labels = await tab.ev(TAB_LABELS);
      const gaps = labels.slice(1).map((l, i) => Math.round((l.left - labels[i].right) * 10) / 10);
      assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 2, `라벨 사이 간격 ${gaps.join(" / ")}px`);
    } finally {
      await tab.close();
    }
  });
}

for (const [width, height, id] of [[1440, 900, "QA-0011"], [390, 844, "QA-0012"]]) {
  test(`a tab count going 0 -> 1 at ${width} moves no tab (CLS < 0.001)`, { skip }, async () => {
    const tab = await openTab("/", width, height);
    try {
      // 추가 has no card waiting for a decision (the server may still hand out its overview from before the last
      // width's ticket went) until the ticket below arrives with a later overview poll.
      await until(tab.ev, `document.querySelectorAll("header [role=tab]")[1]?.textContent === "추가"`);
      await new Promise((ok) => setTimeout(ok, 1500));
      const before = await tab.ev(TAB_LABELS);
      const since = await tab.ev("performance.now()");
      createTicket({ id, status: "awaiting", title: "필터를 저장", severity: "low", screen: "cart", attempt: 1, kind: "improvement", track: "improve" });
      await until(tab.ev, `document.querySelectorAll("header [role=tab]")[1].textContent === "추가1"`);
      await new Promise((ok) => setTimeout(ok, 800));
      const after = await tab.ev(TAB_LABELS);
      const cls = await tab.ev(`window.__shifts.filter(([t]) => t >= ${since}).reduce((sum, [, v]) => sum + v, 0)`);
      for (const [i, b] of before.entries()) {
        const a = after[i];
        assert.ok(Math.abs(a.tabLeft - b.tabLeft) <= 0.5 && Math.abs(a.tabWidth - b.tabWidth) <= 0.5,
          `${b.text}: left ${b.tabLeft} -> ${a.tabLeft}, width ${b.tabWidth} -> ${a.tabWidth}`);
      }
      assert.ok(cls < 0.001, `CLS ${cls}`);
    } finally {
      await tab.close();
      // Gone again, so the next width starts from 0 too.
      rmSync(ticketDir(id), { recursive: true, force: true });
    }
  });
}
