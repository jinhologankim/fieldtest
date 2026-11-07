// The 서버 view's Codex limit card, from the real collector to the screen (issue #70): lib/web.mjs →
// hostStatus → aiLimits → askCodex, with only Codex itself replaced. askCodex runs `sudo ... codex
// app-server`, so each case puts a fake `sudo` first on PATH that answers as app-server would (or never).
// Each case gets its own server process, since the Codex answer is cached in the module.
// Same headless Chrome over DevTools as web-cls.test.mjs; skips when there is no built web/dist or no
// browser (set CHROME to a chrome or headless_shell binary).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;
const SERVER = new URL("./helpers/limits-server.mjs", import.meta.url).pathname;
const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const CHROME = process.env.CHROME || which("google-chrome") || which("chromium");
const skip = !existsSync(DIST) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

// app-server's replies to `initialize` (id 1) and `account/rateLimits/read` (id 2). resetsAt is in seconds.
const reply = (primary, secondary) => {
  const at = (mins) => Math.floor(Date.now() / 1000) + mins * 60;
  const w = (mins, usedPercent) => mins && { usedPercent, windowDurationMins: mins, resetsAt: at(mins) };
  return [{ id: 1, result: {} }, { id: 2, result: { rateLimits: { primary: w(...primary), secondary: secondary && w(...secondary) } } }]
    .map((m) => JSON.stringify(m))
    .join("\n");
};
const CODEX = {
  hang: null,
  weekly: reply([10080, 31], null),
  both: reply([300, 8], [10080, 31]),
};

// Records each call, says its lines if it has any, then holds stdin like app-server until askCodex lets go.
function fakeSudo(dir, answer) {
  const file = join(dir, "sudo");
  const say = answer ? `cat <<'EOF'\n${answer}\nEOF\n` : "";
  writeFileSync(file, `#!/bin/sh\necho "$*" >> "${join(dir, "calls")}"\n${say}exec cat > /dev/null\n`);
  chmodSync(file, 0o755);
}

const servers = [];
async function startServer(mode) {
  const bin = mkdtempSync(join(tmpdir(), "uq-codex-bin-"));
  fakeSudo(bin, CODEX[mode]);
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      HOME: mkdtempSync(join(tmpdir(), "uq-pending-home-")),
      FIELDTEST_DATA: mkdtempSync(join(tmpdir(), "uq-pending-")),
      FIELDTEST_INSTALL: "/nonexistent/install.json",
      PATH: `${bin}:${process.env.PATH}`,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  servers.push(child);
  const port = await new Promise((ok, fail) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/listening (\d+)/);
      if (m) ok(m[1]);
    });
    child.on("exit", (code) => fail(new Error(`서버가 끝났다 (${code})`)));
  });
  const calls = () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n").length : 0);
  return { base: `http://127.0.0.1:${port}`, calls };
}

let chrome, ws;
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
  chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "uq-pending-chrome-"))}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
  for (const s of servers) s.kill();
});

// The Codex card's text and bar count, or null before the card is drawn.
const CODEX_CARD = `(() => {
  const card = [...document.querySelectorAll("[data-slot=card]")].find((c) => c.textContent.includes("Codex 한도"));
  return card && { text: card.textContent, meters: card.querySelectorAll("[role=meter]").length };
})()`;

// Opens the 서버 view at 1440 and returns the Codex card once done(card) holds, or as it is at the deadline.
async function codexCard(base, done, ms) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Page.navigate", { url: `${base}/?v=server` }, sessionId);
    const deadline = Date.now() + ms;
    for (;;) {
      const { result } = await send("Runtime.evaluate", { expression: CODEX_CARD, returnByValue: true }, sessionId);
      if ((result.value && done(result.value)) || Date.now() > deadline) return result.value;
      await new Promise((ok) => setTimeout(ok, 200));
    }
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

test("Codex that never answers: /api/server comes back within 1s and the Codex card reads 확인 중", { skip }, async (t) => {
  const s = await startServer("hang");
  const t0 = performance.now();
  const res = await fetch(`${s.base}/api/server`);
  const ms = Math.round(performance.now() - t0);
  t.diagnostic(`first /api/server: ${res.status} in ${ms}ms`);
  assert.equal(res.status, 200);
  assert.ok(ms < 1000, `/api/server가 ${ms}ms 걸렸다`);
  // Codex gives up after 10s, so the screen is read well before then.
  const c = await codexCard(s.base, () => true, 4000);
  t.diagnostic(`Codex card: ${c?.text}`);
  assert.ok(c, "Codex 카드가 없다");
  assert.match(c.text, /확인 중/);
  assert.doesNotMatch(c.text, /미수집|실패|오류|답하지 않았습니다/);
  assert.ok(s.calls() > 0, "가짜 sudo가 불리지 않았다 (askCodex가 Codex를 다른 길로 부른다)");
});

test("weekly-only Codex plan: 5시간 reads 5시간 한도 없음, not 미수집, next to the weekly bar", { skip }, async (t) => {
  const s = await startServer("weekly");
  const c = await codexCard(s.base, (card) => !/확인 중/.test(card.text), 15000);
  t.diagnostic(`Codex card: ${c?.text}`);
  assert.ok(c, "Codex 카드가 없다");
  assert.match(c.text, /5시간 한도 없음/);
  assert.doesNotMatch(c.text, /미수집|확인 중/);
  assert.match(c.text, /주간.*31%/);
  assert.equal(c.meters, 1);
  assert.ok(s.calls() > 0, "가짜 sudo가 불리지 않았다");
});

test("Codex with both windows: 8% and 31% on two bars, as before", { skip }, async (t) => {
  const s = await startServer("both");
  const c = await codexCard(s.base, (card) => !/확인 중/.test(card.text), 15000);
  t.diagnostic(`Codex card: ${c?.text}`);
  assert.ok(c, "Codex 카드가 없다");
  assert.match(c.text, /5시간.*8%.*주간.*31%/);
  assert.doesNotMatch(c.text, /미수집|확인 중|한도 없음/);
  assert.equal(c.meters, 2);
  assert.ok(s.calls() > 0, "가짜 sudo가 불리지 않았다");
});
