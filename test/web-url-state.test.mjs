// What the address bar keeps across a reload (#56): the board search (?q=) next to the view (?v=) and the open
// ticket (?t=), and the card lines that only repeat the line above them. Same fixture and headless Chrome over
// the DevTools protocol as web-cls.test.mjs; skips when there is no built web/dist or no browser (CHROME=...).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { isDeepStrictEqual } from "node:util";

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;
const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const CHROME = process.env.CHROME || which("google-chrome") || which("chromium");
const skip = !existsSync(DIST) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

const temps = [];
const temp = (prefix) => temps[temps.push(mkdtempSync(join(tmpdir(), prefix))) - 1];
process.env.HOME = temp("uq-url-home-");
process.env.FIELDTEST_DATA = temp("uq-url-");
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { handler } = await import("../lib/web.mjs");
const { createTicket } = await import("../lib/store.mjs");
const { STEPS, completeStep } = await import("../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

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
  // QA-0001 waits for a decision (its stage says the column's 승인 대기 again); QA-0005 waits for CI and Codex
  // with no CI report yet (stage CI·Codex 리뷰 대기, wait line CI·Codex 대기); QA-0007 is on the 추가 board.
  createTicket({ id: "QA-0001", status: "awaiting", title: "장바구니 합계가 NaN", severity: "high", screen: "cart", attempt: 1, kind: "defect", track: "fix" });
  createTicket({ id: "QA-0002", status: "fixing", title: "긴 이름이 넘친다", severity: "low", screen: "product", attempt: 1, kind: "defect", track: "fix" });
  createTicket({ id: "QA-0005", status: "pr-review", title: "쿠폰이 두 번 적용된다", severity: "medium", screen: "cart", attempt: 1, kind: "defect", track: "fix", pr: { number: 9, url: "u", round: 0 } });
  createTicket({ id: "QA-0007", status: "awaiting", title: "최근 본 상품 제안", severity: "low", screen: "product", attempt: 1, kind: "improvement", track: "improve" });
  server = createServer(handler());
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;

  chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    `--user-data-dir=${temp("uq-url-chrome-")}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"], detached: true });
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
const SEARCH = `document.querySelector("[aria-label='티켓 검색']")`;
// Ids of the cards on the board, in DOM order.
const CARDS = `[...document.querySelectorAll("[role=button][aria-label^='QA-']")].map((c) => c.getAttribute("aria-label").split(" ")[0])`;
const DIALOG = `!!document.querySelector("[role=dialog]")`;
const URL_NOW = "location.pathname + location.search";
const PARAMS = "Object.fromEntries(new URLSearchParams(location.search))";
const VALUE = `${SEARCH}.value`;

// A tab on path at 1440 that stays open for the steps of one test; the board is up when it returns.
async function open(path) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const ev = async (expression) =>
    (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
  // A loaded server can take seconds to draw or to update the URL, so re-read every 100ms until expression gives
  // expected, and after 10s fail with the last value read, instead of reading once after a fixed wait.
  const expect = async (expression, expected) => {
    for (const end = Date.now() + 10_000; ; await wait(100)) {
      const value = await ev(expression);
      if (isDeepStrictEqual(value, expected)) return;
      if (Date.now() >= end) {
        assert.deepEqual(value, expected, `10초 동안 기다려도 ${JSON.stringify(expected)}가 아니다 (마지막 값: ${JSON.stringify(value)}): ${expression}`);
      }
    }
  };
  const until = (expression) => expect(`!!(${expression})`, true);
  // window.stale marks the page before a reload, so the old page isn't taken for the reloaded one.
  const ready = () => until(`!window.stale && !!${SEARCH} && ${CARDS}.length > 0`);
  const tab = {
    ev,
    expect,
    until,
    // One keystroke at a time into the search box, like a person typing. The 30ms between keys is typing speed,
    // not a wait for the page, so it stays; what typing changes is read with expect().
    type: async (text) => {
      await ev(`${SEARCH}.focus()`);
      for (const ch of text) {
        await send("Input.insertText", { text: ch }, sessionId);
        await wait(30);
      }
    },
    // A real mouse click on the centre of what selector finds (Radix tabs answer the press, not el.click()).
    click: async (selector) => {
      const { x, y } = await ev(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
      }
    },
    backspace: async (times) => {
      await ev(`${SEARCH}.focus(), ${SEARCH}.setSelectionRange(${SEARCH}.value.length, ${SEARCH}.value.length)`);
      for (let i = 0; i < times; i++) {
        for (const type of ["keyDown", "keyUp"]) {
          await send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, sessionId);
        }
        await wait(30);
      }
    },
    reload: async () => {
      await ev("window.stale = true");
      await send("Page.reload", {}, sessionId);
      await ready();
    },
    back: () => ev("history.back()"),
    close: () => send("Target.closeTarget", { targetId }),
  };
  await send("Page.navigate", { url: base + path }, sessionId);
  await ready();
  return tab;
}

async function inTab(path, steps) {
  const tab = await open(path);
  try {
    await steps(tab);
  } finally {
    await tab.close();
  }
}

test("typing a search puts it in ?q= without adding a history entry per keystroke", { skip }, () =>
  inTab("/", async (tab) => {
    const entries = await tab.ev("history.length");
    await tab.type("NaN");
    await tab.expect(URL_NOW, "/?q=NaN");
    assert.equal(await tab.ev("history.length"), entries);
    await tab.expect(CARDS, ["QA-0001"]);
  }));

test("a reload keeps the search and what it found", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.type("쿠폰");
    // Reload only once the search is in the URL, as a person would after seeing it filter.
    await tab.expect(PARAMS, { q: "쿠폰" });
    await tab.reload();
    await tab.expect(VALUE, "쿠폰");
    await tab.expect(CARDS, ["QA-0005"]);
  }));

test("?q= keeps ?v= and ?t=, and they keep it, through typing, opening, a reload and back", { skip }, () =>
  inTab("/?v=add&q=%EC%B5%9C%EA%B7%BC", async (tab) => {
    await tab.expect(VALUE, "최근");
    await tab.type(" 본");
    await tab.expect(PARAMS, { v: "add", q: "최근 본" });
    await tab.expect(CARDS, ["QA-0007"]);

    await tab.click("[role=button][aria-label^='QA-0007 ']");
    await tab.until(DIALOG);
    await tab.expect(PARAMS, { v: "add", q: "최근 본", t: "QA-0007" });

    await tab.reload();
    await tab.until(DIALOG);
    await tab.expect(PARAMS, { v: "add", q: "최근 본", t: "QA-0007" });
    await tab.expect(VALUE, "최근 본");

    await tab.back();
    await tab.expect(DIALOG, false);
    await tab.expect(PARAMS, { v: "add", q: "최근 본" });
  }));

test("emptying the search drops q from the URL and nothing else", { skip }, () =>
  inTab("/?v=add&q=%EC%B5%9C%EA%B7%BC", async (tab) => {
    const entries = await tab.ev("history.length");
    await tab.backspace(2);
    await tab.expect(VALUE, "");
    await tab.expect(URL_NOW, "/?v=add");
    assert.equal(await tab.ev("history.length"), entries);
  }));

test("?t= reopens the ticket on reload, and back closes it", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.click("[role=button][aria-label^='QA-0001 ']");
    await tab.until(DIALOG);
    await tab.expect(URL_NOW, "/?t=QA-0001");
    await tab.reload();
    await tab.until(DIALOG);
    await tab.back();
    await tab.expect(DIALOG, false);
    await tab.expect(URL_NOW, "/");
  }));

test("?v= keeps the chosen view through a reload", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.click("header [role=tab]:nth-child(2)");
    await tab.until(`location.search === "?v=add"`);
    await tab.reload();
    await tab.expect(`document.querySelector("header [role=tab][aria-selected=true]").textContent.startsWith("추가")`, true);
    await tab.expect(CARDS, ["QA-0007"]);
  }));

const cardText = (id) => `document.querySelector("[role=button][aria-label^='${id} ']").innerText`;

test("the QA-0005 card says CI·Codex once: no 'CI·Codex 대기' line under 'CI·Codex 리뷰 대기'", { skip }, () =>
  inTab("/", async (tab) => {
    // The stage line comes with the rest of the card's lines, so once it is drawn the card is whole.
    await tab.until(`/CI·Codex 리뷰 대기/.test(${cardText("QA-0005")})`);
    const text = await tab.ev(cardText("QA-0005"));
    assert.match(text, /CI·Codex 리뷰 대기/);
    assert.doesNotMatch(text, /CI·Codex 대기/, text);
  }));

test("a card in the 승인 대기 column doesn't say 승인 대기 again", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.until(`[...document.querySelectorAll("body *")].some((e) =>
      e.children.length === 0 && e.textContent.trim() === "승인 대기" && !e.closest("[aria-label^='QA-']"))`);
    const text = await tab.ev(cardText("QA-0001"));
    assert.doesNotMatch(text, /승인 대기/, text);
  }));
