// The 서버 view's AI limit cards read the three window states of /api/server (issue #70): a window the plan
// does not have ({absent}), an account not read yet ({pending}), and a read that failed ({error}).
// Same headless Chrome over DevTools as web-cls.test.mjs; /api/server is a fixed response the test swaps.
// Skips when there is no built web/dist or no browser (set CHROME to a chrome or headless_shell binary).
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

process.env.HOME = mkdtempSync(join(tmpdir(), "uq-limits-home-"));
process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-limits-"));
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { handler } = await import("../lib/web.mjs");
const { STEPS, completeStep } = await import("../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

const at = new Date().toISOString();
const soon = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const CLAUDE = { name: "Claude", at, fiveHour: { percent: 12, resetsAt: soon(3) }, week: { percent: 40, resetsAt: soon(50) } };
const CODEX_OK = { name: "Codex", at, fiveHour: { percent: 8, resetsAt: soon(2) }, week: { percent: 31, resetsAt: soon(90) } };
const LIMITS = {
  ok: [CLAUDE, CODEX_OK],
  weekOnly: [CLAUDE, { name: "Codex", at, fiveHour: { absent: true }, week: { percent: 31, resetsAt: soon(90) } }],
  fiveHourOnly: [CLAUDE, { name: "Codex", at, fiveHour: { percent: 8, resetsAt: soon(2) }, week: { absent: true } }],
  pending: [CLAUDE, { name: "Codex", at: null, pending: true, fiveHour: { pending: true }, week: { pending: true } }],
  error: [CLAUDE, { name: "Codex", at, fiveHour: { percent: 8, resetsAt: soon(2) }, week: { error: "한도를 읽지 못했습니다" } }],
};
let limits = LIMITS.ok;
const status = () => ({
  at: new Date().toISOString(),
  host: { name: "fixture", os: "Debian", kernel: "6.12", arch: "x64", uptimeSec: 3600, instance: null },
  cpu: { percent: 20, cores: 2, load: [0.4, 0.3, 0.2] },
  memory: { totalBytes: 8e9, availableBytes: 5e9, swapTotalBytes: 0, swapUsedBytes: 0 },
  disk: { path: "/data", totalBytes: 100e9, freeBytes: 60e9 },
  services: [],
  slack: true,
  version: { current: null, waiting: null },
  checks: [],
  limits,
  groups: [],
  top: [],
});

let server, base, chrome, ws;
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
  const handle = handler();
  server = createServer((req, res) => {
    if (!req.url.startsWith("/api/server")) return handle(req, res);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(status()));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;

  chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "uq-limits-chrome-"))}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((ok, fail) => {
    let err = "";
    chrome.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\S+)/);
      if (m) ok(m[1]);
    });
    chrome.on("exit", (code) => fail(new Error(`브라우저가 끝났다 (${code}): ${err}`)));
    chrome.on("error", (e) => fail(new Error(`브라우저를 띄우지 못했다 (${CHROME}): ${e.message}`)));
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
}, { timeout: 20_000 });

after(() => {
  ws?.close();
  chrome?.kill();
  server?.close();
});

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Opens /?v=server at width and hands a function that evaluates in the page; closes the tab afterwards.
async function withPage(width, height, use) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Page.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await send("Page.navigate", { url: `${base}/?v=server` }, sessionId);
    const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
    // A loaded server can take well over 2s to draw, so wait for the card instead of a fixed 2s.
    await until(evaluate, (c) => c !== null, "Codex 카드가 나타나지 않았다");
    return await use(evaluate);
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

// Re-reads the Codex card every 200ms until ready(card); after ms, fails with what it waited for and the last card read.
async function until(evaluate, ready, what, ms = 10_000) {
  for (const end = Date.now() + ms; ; await wait(200)) {
    const c = await evaluate(CODEX);
    if (ready(c)) return c;
    if (Date.now() >= end) throw new Error(`${ms / 1000}초 동안 ${what} (마지막으로 읽은 카드: ${c ? c.text : "없음"})`);
  }
}

// What the Codex card shows: its text, its height, its meters, and the color of each line that names a
// state next to the color of the card's own muted title.
const CODEX = `(() => {
  const card = [...document.querySelectorAll("[data-slot=card]")].find((c) => c.textContent.includes("Codex 한도"));
  if (!card) return null;
  const color = (el) => el && getComputedStyle(el).color;
  const leaf = (t) => [...card.querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent.includes(t));
  const title = leaf("Codex 한도");
  return {
    text: card.textContent,
    height: card.getBoundingClientRect().height,
    meters: card.querySelectorAll("[role=meter]").length,
    muted: color(title),
    colorOf: Object.fromEntries(["5시간 한도 없음", "주간 한도 없음", "확인 중"].map((t) => [t, color(leaf(t))])),
  };
})()`;

for (const width of [1440, 390]) {
  test(`weekly-only plan at ${width}: 5시간 reads "5시간 한도 없음" in muted text with no bar`, { skip }, async () => {
    limits = LIMITS.weekOnly;
    const c = await withPage(width, 900, (evaluate) => evaluate(CODEX));
    assert.ok(c, "Codex 카드가 없다");
    assert.match(c.text, /5시간 한도 없음/);
    assert.doesNotMatch(c.text, /미수집/);
    assert.equal(c.meters, 1, "주간 막대 하나만");
    assert.equal(c.colorOf["5시간 한도 없음"], c.muted, "흐린 글씨(제목과 같은 색)");
  });
}

test(`5-hour-only plan: 주간 reads "주간 한도 없음" in muted text with no bar`, { skip }, async () => {
  limits = LIMITS.fiveHourOnly;
  const c = await withPage(1440, 900, (evaluate) => evaluate(CODEX));
  assert.ok(c, "Codex 카드가 없다");
  assert.match(c.text, /주간 한도 없음/);
  assert.doesNotMatch(c.text, /미수집/);
  assert.equal(c.meters, 1, "5시간 막대 하나만");
  assert.equal(c.colorOf["주간 한도 없음"], c.muted);
});

for (const width of [1440, 390]) {
  for (const [arrives, name] of [[LIMITS.ok, "values"], [LIMITS.weekOnly, "a weekly-only plan"]]) {
    test(`pending Codex at ${width} reads 확인 중 and keeps its height when ${name} arrive`, { skip }, async () => {
      limits = LIMITS.pending;
      const [before, afterwards] = await withPage(width, 900, async (evaluate) => {
        const first = await evaluate(CODEX);
        limits = arrives;
        // The view refetches every 5s; allow that plus the usual 10s.
        return [first, await until(evaluate, (c) => c && !c.text.includes("확인 중"), "Codex 카드의 \"확인 중\"이 사라지지 않았다", 15_000)];
      });
      assert.ok(before, "Codex 카드가 없다");
      assert.match(before.text, /확인 중/);
      assert.doesNotMatch(before.text, /미수집/);
      assert.equal(before.meters, 0);
      assert.equal(before.colorOf["확인 중"], before.muted);
      assert.doesNotMatch(afterwards.text, /확인 중/);
      assert.ok(Math.abs(afterwards.height - before.height) <= 0.5, `카드 높이 ${before.height} → ${afterwards.height}`);
    });
  }
}

test(`a window that failed still reads 미수집 · reason`, { skip }, async () => {
  limits = LIMITS.error;
  const c = await withPage(1440, 900, (evaluate) => evaluate(CODEX));
  assert.ok(c, "Codex 카드가 없다");
  assert.match(c.text, /미수집 · 한도를 읽지 못했습니다/);
  assert.equal(c.meters, 1);
});
