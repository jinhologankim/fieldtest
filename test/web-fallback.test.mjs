// Without color-mix() (Safari 15.4–16.1) the pre-mixed colors must paint what color-mix() paints, issues #50 and #62.
// Renders the real dashboard in headless Chrome twice, as built and with the CSS a browser without color-mix() keeps
// (see helpers/fallback-browser.mjs), and compares computed colors. Skips when there is no built web/dist or no
// browser (set CHROME to a chrome binary).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { COLOR_FNS, contrast, DIST, findChrome, openAttemptsTab, openPage, openRejectDialog, seed, startChrome, startServers } from "./helpers/fallback-browser.mjs";

const CHROME = findChrome();
const skip = !existsSync(join(DIST, "index.html")) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

let servers, browser;
// measured[path][theme] = what measure() read.
const measured = {};

// Board chips and top tab badge on /, the attempts tab's severity chip and the reject dialog on /?t=QA-0001.
async function measure(base, theme) {
  const board = await openPage(browser, `${base}/`, { theme });
  const sheet = await openPage(browser, `${base}/?t=QA-0001`, { theme });
  try {
    await board.waitFor(`!!document.querySelector(".premixed-count-chip") && !!document.querySelector(".premixed-tab-badge")`, "board chips");
    await board.settle();
    const chip = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); const bg = backdrop(el);
      return { bg, text: over(rgba(getComputedStyle(el).color), bg) }; })()`;
    const out = await board.evaluate(`(() => { ${COLOR_FNS}
      const mixRules = [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r.cssText.includes("color-mix(")).length;
      return { mixRules, count: ${chip(".premixed-count-chip")}, tab: ${chip(".premixed-tab-badge")} }; })()`);
    await openAttemptsTab(sheet);
    out.severity = await sheet.evaluate(`(() => { ${COLOR_FNS} return ${chip(".premixed-severity-chip")}; })()`);
    await openRejectDialog(sheet);
    Object.assign(out, await sheet.evaluate(`(() => { ${COLOR_FNS}
      const box = document.activeElement;
      const footer = document.querySelector("[data-slot=dialog-footer]");
      const ring = shadowColor(box, "3px");
      return {
        focusVisible: box.matches(":focus-visible"),
        ring: ring && rgba(ring),
        ringPainted: ring && over(rgba(ring), backdrop(box.parentElement)),
        footer: rgba(getComputedStyle(footer).backgroundColor),
        footerPainted: backdrop(footer),
      }; })()`));
    return out;
  } finally {
    await board.close();
    await sheet.close();
  }
}

before(async () => {
  if (skip) return;
  await seed();
  servers = await startServers();
  browser = await startChrome(CHROME);
  for (const path of ["colormix", "fallback"]) {
    measured[path] = {};
    for (const theme of ["light", "dark"]) measured[path][theme] = await measure(servers[path], theme);
  }
});

after(() => {
  browser?.close();
  servers?.close();
});

const rgb = (v) => `rgb(${v.slice(0, 3).join(" ")}${v.length > 3 ? ` / ${v[3]}` : ""})`;
// Within `steps` 8-bit steps on every channel (alpha too, when there is one).
const near = (got, want, what, steps = 1) =>
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= steps), `${what}: fallback ${rgb(got)} vs color-mix ${rgb(want)}`);

test("the fallback page has no color-mix() left and the color-mix page does (the rewrite took)", { skip }, () => {
  for (const theme of ["light", "dark"]) {
    assert.ok(measured.colormix[theme].mixRules > 0, `${theme} color-mix page rules with color-mix(): ${measured.colormix[theme].mixRules}`);
    assert.equal(measured.fallback[theme].mixRules, 0, `${theme} fallback page rules with color-mix()`);
  }
});

for (const theme of ["light", "dark"]) {
  test(`without color-mix(), ${theme} theme: the reject dialog's focus ring keeps color-mix()'s color and alpha`, { skip }, () => {
    const [mix, fb] = [measured.colormix[theme], measured.fallback[theme]];
    assert.ok(mix.focusVisible && fb.focusVisible, "the reason box is :focus-visible on both paths");
    assert.ok(mix.ring && fb.ring, `a 3px ring on both paths: ${mix.ring} / ${fb.ring}`);
    near(fb.ring, mix.ring, `${theme} ring rgba`);
    near(fb.ringPainted, mix.ringPainted, `${theme} ring over the dialog`);
  });

  test(`without color-mix(), ${theme} theme: the reject dialog's footer keeps color-mix()'s color and alpha`, { skip }, () => {
    const [mix, fb] = [measured.colormix[theme], measured.fallback[theme]];
    near(fb.footer, mix.footer, `${theme} footer rgba`);
    near(fb.footerPainted, mix.footerPainted, `${theme} footer over the dialog`);
  });

  for (const [key, name] of [["count", "board column count chip"], ["severity", "attempts tab severity chip"], ["tab", "top tab count badge"]]) {
    test(`without color-mix(), ${theme} theme: the ${name} paints what color-mix() paints and keeps 4.5:1`, { skip }, () => {
      const [mix, fb] = [measured.colormix[theme][key], measured.fallback[theme][key]];
      near(fb.bg, mix.bg, `${theme} ${name} background`);
      near(fb.text, mix.text, `${theme} ${name} text`);
      const ratio = contrast(fb.text, fb.bg);
      assert.ok(ratio >= 4.5, `${theme} ${name} is ${ratio.toFixed(2)}:1 without color-mix()`);
    });
  }
}
