// The fieldtest row under 메모리를 쓰는 작업 on the 서버 view (issue #38): now / MemoryHigh with a bar, MemoryMax
// and CPUWeight underneath, (기본값) when install.json sets none, no bar when systemctl could not say, and no
// row from a server that sends no fieldtestLimits. sizeBytes is the web side of setup/limits.sh limit_bytes.
// Same headless Chrome over DevTools as web-server-limits.test.mjs; /api/server is a fixed response the test swaps.
// The browser cases skip when there is no built web/dist or no browser (set CHROME to a chrome binary).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { sizeBytes } from "../web/src/lib/format.ts";

test("sizeBytes reads systemd sizes like limit_bytes and refuses the rest", () => {
  assert.equal(sizeBytes("8G"), 8 * 1024 ** 3);
  assert.equal(sizeBytes("512M"), 512 * 1024 ** 2);
  assert.equal(sizeBytes("1T"), 1024 ** 4);
  assert.equal(sizeBytes("64K"), 64 * 1024);
  assert.equal(sizeBytes("1073741824"), 1024 ** 3);
  for (const bad of ["", "0", "08G", "8g", "8GB", "8.5G", "-1G", "infinity", " 8G", "12345678901234"]) {
    assert.equal(sizeBytes(bad), null, bad);
  }
});

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;
const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const CHROME = process.env.CHROME || which("google-chrome") || which("chromium");
const skip = !existsSync(DIST) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

// Every directory this file makes, removed in after() so runs do not pile up in /tmp.
const temps = [];
const temp = (prefix) => temps[temps.push(mkdtempSync(join(tmpdir(), prefix))) - 1];
process.env.HOME = temp("uq-ftlimit-home-");
process.env.FIELDTEST_DATA = temp("uq-ftlimit-");
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { handler } = await import("../lib/web.mjs");
const { STEPS, completeStep } = await import("../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

const GiB = 1024 ** 3;
// APPLIED: systemd applies the caps install.json sets; NOT_APPLIED: it shows infinity for both.
const APPLIED = { memoryHighBytes: 8 * GiB, memoryMaxBytes: 10 * GiB };
const NOT_APPLIED = { memoryHighBytes: null, memoryMaxBytes: null };
const CAPS = { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50, ...APPLIED };
const LIMITS = {
  current: { ...CAPS, source: "install", memoryCurrentBytes: 4 * GiB },
  near: { ...CAPS, source: "install", memoryCurrentBytes: 7.2 * GiB },
  unread: { ...CAPS, source: "install", memoryCurrentBytes: null },
  default: { ...CAPS, source: "default", memoryCurrentBytes: 3 * GiB },
  notApplied: { ...CAPS, ...NOT_APPLIED, source: "install", memoryCurrentBytes: 2 * GiB },
  unknownSize: { memoryHigh: "lots", memoryMax: "10G", cpuWeight: 50, ...NOT_APPLIED, source: "install", memoryCurrentBytes: 3 * GiB },
  absent: undefined,
};
let fieldtestLimits = LIMITS.current;
const status = () => ({
  at: new Date().toISOString(),
  host: { name: "fixture", os: "Debian", kernel: "6.12", arch: "x64", uptimeSec: 3600, instance: null },
  cpu: { percent: 20, cores: 2, load: [0.4, 0.3, 0.2] },
  memory: { totalBytes: 16 * GiB, availableBytes: 9 * GiB, swapTotalBytes: 0, swapUsedBytes: 0 },
  disk: { path: "/data", totalBytes: 100e9, freeBytes: 60e9 },
  services: [],
  slack: true,
  version: { current: null, waiting: null },
  checks: [],
  limits: [],
  fieldtestLimits,
  groups: [{ kind: "fieldtest", label: "fieldtest", count: 1, cpu: 3, rssBytes: 2 * GiB }],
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
    `--user-data-dir=${temp("uq-ftlimit-chrome-")}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"], detached: true });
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

after(async () => {
  ws?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise((ok) => chrome.once("exit", ok));
  }
  // Chrome's helper processes share its process group (detached above) and can still be writing the profile
  // after it exits; end them and wait up to 10s until the group is gone before removing the profile.
  if (chrome) {
    const alive = () => { try { process.kill(-chrome.pid, 0); return true; } catch { return false; } };
    if (alive()) try { process.kill(-chrome.pid, "SIGTERM"); } catch {}
    for (const end = Date.now() + 10_000; alive() && Date.now() < end; ) await wait(100);
  }
  server?.close();
  for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Opens /?v=server at width with the given fieldtestLimits and returns what MEMORY_CARD reads.
async function memoryCard(limits, width = 1440) {
  fieldtestLimits = limits;
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Page.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await send("Page.navigate", { url: `${base}/?v=server` }, sessionId);
    // A loaded server can take well over 2s to draw, so re-read every 200ms for up to 10s instead of a fixed wait.
    const what = limits ? "fieldtest 서비스 상한 줄이 있는 메모리 카드" : "메모리 카드";
    const ready = limits ? (c) => c?.text.includes("fieldtest 서비스 상한") : (c) => c !== null;
    for (const end = Date.now() + 10_000; ; await wait(200)) {
      const c = (await send("Runtime.evaluate", { expression: MEMORY_CARD, returnByValue: true }, sessionId)).result.value;
      if (ready(c)) return c;
      if (Date.now() >= end) throw new Error(`10초 동안 ${what}가 나타나지 않았다 (마지막으로 읽은 카드: ${c ? c.text : "없음"})`);
    }
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

// The memory card's text, its fieldtest meter, the color of the 지금 figure next to plain text, and whether
// anything in the card runs past its right edge.
const MEMORY_CARD = `(() => {
  const card = [...document.querySelectorAll("[data-slot=card]")].find((c) => c.textContent.includes("메모리를 쓰는 작업"));
  if (!card) return null;
  const meter = card.querySelector("[role=meter][aria-label='fieldtest 서비스 메모리 상한 사용률']");
  const now = [...card.querySelectorAll("span")].find((el) => el.children.length === 0 && el.textContent.startsWith("지금 "));
  const right = card.getBoundingClientRect().right;
  return {
    text: card.textContent,
    meter: meter && Number(meter.getAttribute("aria-valuenow")),
    nowColor: now && getComputedStyle(now).color,
    plainColor: getComputedStyle(card).color,
    overflow: [...card.querySelectorAll("*")].some((el) => el.getBoundingClientRect().right > right + 0.5),
  };
})()`;

for (const width of [1440, 390]) {
  test(`at ${width}: 지금 4.0GB / 상한 8.0GB with a 50% bar, 10.0GB and CPU 비중 50 underneath`, { skip }, async () => {
    const c = await memoryCard(LIMITS.current, width);
    assert.ok(c, "메모리 카드가 없다");
    assert.match(c.text, /fieldtest 서비스 상한/);
    assert.match(c.text, /지금 4\.0GB \/ 상한 8\.0GB/);
    assert.match(c.text, /10\.0GB를 넘으면 종료/);
    assert.match(c.text, /CPU 비중 50/);
    assert.doesNotMatch(c.text, /기본값/);
    assert.doesNotMatch(c.text, /적용 안 됨/);
    assert.equal(c.meter, 50);
    assert.equal(c.nowColor, c.plainColor, "85% 아래는 경고 색이 아니다");
    assert.equal(c.overflow, false, "카드 밖으로 넘치는 것이 없다");
  });
}

test("near the cap (90%) the figure and bar take the warning color", { skip }, async () => {
  const c = await memoryCard(LIMITS.near);
  assert.match(c.text, /지금 7\.2GB \/ 상한 8\.0GB/);
  assert.equal(c.meter, 90);
  assert.notEqual(c.nowColor, c.plainColor);
});

test("memoryCurrentBytes null: 지금 쓰는 양을 못 읽음 and no bar", { skip }, async () => {
  const c = await memoryCard(LIMITS.unread);
  assert.match(c.text, /지금 쓰는 양을 못 읽음 \/ 상한 8\.0GB/);
  assert.equal(c.meter, null);
});

test('source "default" adds (기본값)', { skip }, async () => {
  const c = await memoryCard(LIMITS.default);
  assert.match(c.text, /CPU 비중 50 \(기본값\)/);
});

for (const width of [1440, 390]) {
  test(`at ${width}: caps systemd applies read 상한 8.0GB, 상한부터 느려지고 10.0GB를 넘으면 종료됩니다`, { skip }, async () => {
    const c = await memoryCard(LIMITS.current, width);
    assert.match(c.text, /\/ 상한 8\.0GB/);
    assert.match(c.text, /상한부터 느려지고 10\.0GB를 넘으면 종료됩니다 · CPU 비중 50/);
    assert.doesNotMatch(c.text, /설정 |적용 안 됨/);
  });

  test(`at ${width}: caps systemd shows as infinity read 설정 8.0GB · 적용 안 됨, with no bar and no slow/kill claim`, { skip }, async () => {
    const c = await memoryCard(LIMITS.notApplied, width);
    assert.match(c.text, /지금 2\.0GB \/ 설정 8\.0GB · 적용 안 됨/);
    assert.match(c.text, /종료 설정 10\.0GB · 적용 안 됨 · CPU 비중 50/);
    assert.doesNotMatch(c.text, /상한 8\.0GB|느려지|넘으면 종료/);
    assert.equal(c.meter, null);
    assert.equal(c.overflow, false, "카드 밖으로 넘치는 것이 없다");
  });
}

// Was "/ 상한 lots" before the applied caps: an unreadable size only shows where systemd applies nothing.
test("a size it cannot read is shown as written, with no bar", { skip }, async () => {
  const c = await memoryCard(LIMITS.unknownSize);
  assert.match(c.text, /지금 3\.0GB \/ 설정 lots · 적용 안 됨/);
  assert.equal(c.meter, null);
});

test("a server that sends no fieldtestLimits shows no row and the card still renders", { skip }, async () => {
  const c = await memoryCard(LIMITS.absent);
  assert.ok(c, "메모리 카드가 없다");
  assert.doesNotMatch(c.text, /fieldtest 서비스 상한/);
});
