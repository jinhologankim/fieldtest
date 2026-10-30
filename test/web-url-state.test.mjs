// What the address bar keeps across a reload (#56): the board search (?q=) next to the view (?v=) and the open
// ticket (?t=), and the card lines that only repeat the line above them. Same fixture and headless Chrome over
// the DevTools protocol as web-cls.test.mjs; skips when there is no built web/dist or no browser (CHROME=...).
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

process.env.HOME = mkdtempSync(join(tmpdir(), "uq-url-home-"));
process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-url-"));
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
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "uq-url-chrome-"))}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const SEARCH = `document.querySelector("[aria-label='티켓 검색']")`;
// Ids of the cards on the board, in DOM order.
const CARDS = `[...document.querySelectorAll("[role=button][aria-label^='QA-']")].map((c) => c.getAttribute("aria-label").split(" ")[0])`;
const DIALOG = `!!document.querySelector("[role=dialog]")`;

// A tab on path at 1440 that stays open for the steps of one test; the board is up when it returns.
async function open(path) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const ev = async (expression) =>
    (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
  const until = async (expression, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await ev(expression)) return;
    assert.fail(`기다려도 참이 안 됨: ${expression}`);
  };
  const ready = async () => {
    await until(`!!${SEARCH} && ${CARDS}.length > 0`);
    await wait(500);
  };
  const tab = {
    ev,
    until,
    url: () => ev("location.pathname + location.search"),
    params: () => ev("Object.fromEntries(new URLSearchParams(location.search))"),
    // One keystroke at a time into the search box, like a person typing.
    type: async (text) => {
      await ev(`${SEARCH}.focus()`);
      for (const ch of text) {
        await send("Input.insertText", { text: ch }, sessionId);
        await wait(30);
      }
      await wait(300);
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
      await wait(300);
    },
    backspace: async (times) => {
      await ev(`${SEARCH}.focus(), ${SEARCH}.setSelectionRange(${SEARCH}.value.length, ${SEARCH}.value.length)`);
      for (let i = 0; i < times; i++) {
        for (const type of ["keyDown", "keyUp"]) {
          await send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, sessionId);
        }
        await wait(30);
      }
      await wait(300);
    },
    reload: async () => {
      await send("Page.reload", {}, sessionId);
      await wait(300);
      await ready();
    },
    back: async () => {
      await ev("history.back()");
      await wait(600);
    },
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
    assert.equal(await tab.url(), "/?q=NaN");
    assert.equal(await tab.ev("history.length"), entries);
    assert.deepEqual(await tab.ev(CARDS), ["QA-0001"]);
  }));

test("a reload keeps the search and what it found", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.type("쿠폰");
    await tab.reload();
    assert.equal(await tab.ev(`${SEARCH}.value`), "쿠폰");
    assert.deepEqual(await tab.ev(CARDS), ["QA-0005"]);
  }));

test("?q= keeps ?v= and ?t=, and they keep it, through typing, opening, a reload and back", { skip }, () =>
  inTab("/?v=add&q=%EC%B5%9C%EA%B7%BC", async (tab) => {
    assert.equal(await tab.ev(`${SEARCH}.value`), "최근");
    await tab.type(" 본");
    assert.deepEqual(await tab.params(), { v: "add", q: "최근 본" });
    assert.deepEqual(await tab.ev(CARDS), ["QA-0007"]);

    await tab.click("[role=button][aria-label^='QA-0007 ']");
    await tab.until(DIALOG);
    assert.deepEqual(await tab.params(), { v: "add", q: "최근 본", t: "QA-0007" });

    await tab.reload();
    await tab.until(DIALOG);
    assert.deepEqual(await tab.params(), { v: "add", q: "최근 본", t: "QA-0007" });
    assert.equal(await tab.ev(`${SEARCH}.value`), "최근 본");

    await tab.back();
    assert.equal(await tab.ev(DIALOG), false);
    assert.deepEqual(await tab.params(), { v: "add", q: "최근 본" });
  }));

test("emptying the search drops q from the URL and nothing else", { skip }, () =>
  inTab("/?v=add&q=%EC%B5%9C%EA%B7%BC", async (tab) => {
    const entries = await tab.ev("history.length");
    await tab.backspace(2);
    assert.equal(await tab.ev(`${SEARCH}.value`), "");
    assert.equal(await tab.url(), "/?v=add");
    assert.equal(await tab.ev("history.length"), entries);
  }));

test("?t= reopens the ticket on reload, and back closes it", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.click("[role=button][aria-label^='QA-0001 ']");
    await tab.until(DIALOG);
    assert.equal(await tab.url(), "/?t=QA-0001");
    await tab.reload();
    await tab.until(DIALOG);
    await tab.back();
    assert.equal(await tab.ev(DIALOG), false);
    assert.equal(await tab.url(), "/");
  }));

test("?v= keeps the chosen view through a reload", { skip }, () =>
  inTab("/", async (tab) => {
    await tab.click("header [role=tab]:nth-child(2)");
    await tab.until(`location.search === "?v=add"`);
    await tab.reload();
    assert.equal(await tab.ev(`document.querySelector("header [role=tab][aria-selected=true]").textContent.startsWith("추가")`), true);
    assert.deepEqual(await tab.ev(CARDS), ["QA-0007"]);
  }));

const cardText = (id) => `document.querySelector("[role=button][aria-label^='${id} ']").innerText`;

test("the QA-0005 card says CI·Codex once: no 'CI·Codex 대기' line under 'CI·Codex 리뷰 대기'", { skip }, () =>
  inTab("/", async (tab) => {
    const text = await tab.ev(cardText("QA-0005"));
    assert.match(text, /CI·Codex 리뷰 대기/);
    assert.doesNotMatch(text, /CI·Codex 대기/, text);
  }));

test("a card in the 승인 대기 column doesn't say 승인 대기 again", { skip }, () =>
  inTab("/", async (tab) => {
    const column = await tab.ev(`[...document.querySelectorAll("body *")].some((e) =>
      e.children.length === 0 && e.textContent.trim() === "승인 대기" && !e.closest("[aria-label^='QA-']"))`);
    assert.ok(column, "승인 대기 열 제목이 없다");
    const text = await tab.ev(cardText("QA-0001"));
    assert.doesNotMatch(text, /승인 대기/, text);
  }));
