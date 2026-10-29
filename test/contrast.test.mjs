import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Light-theme gray text on the board and muted surfaces must keep WCAG 1.4.3 (4.5:1 for small text), issue #12.
// Contrast is computed from the color tokens, so it needs no browser.
const css = readFileSync(new URL("../web/src/index.css", import.meta.url), "utf8");
const board = readFileSync(new URL("../web/src/components/board/board.tsx", import.meta.url), "utf8");
const prTab = readFileSync(new URL("../web/src/components/detail/pr-tab.tsx", import.meta.url), "utf8");
const attemptsTab = readFileSync(new URL("../web/src/components/detail/attempts-tab.tsx", import.meta.url), "utf8");

const root = css.match(/:root\s*{([^}]*)}/)[1];
const token = (name) => {
  const m = root.match(new RegExp(`--${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`));
  assert.ok(m, `light token --${name} is a plain oklch()`);
  return oklchToSrgb(...m.slice(1).map(Number));
};

// OKLab → linear sRGB (Björn Ottosson), then the sRGB transfer curve. Channels are 0..1, gamma-encoded.
function oklchToSrgb(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((x) => {
    const v = Math.min(1, Math.max(0, x));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  });
}

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (fg, bg) => {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// A translucent color (Tailwind's `/N` modifier) painted over an opaque one, blended in sRGB like the browser does.
const over = (color, alpha, under) => color.map((v, i) => v * alpha + under[i] * (1 - alpha));

// `bg-foreground/8` → over(foreground, 0.08, under); `text-muted-foreground` → the token as is.
const paint = (cls, prefix, under) => {
  const m = cls.match(new RegExp(`\\b${prefix}-([a-z-]+?)(?:/(\\d+))?(?=\\s|$)`));
  assert.ok(m, `${prefix}- class in "${cls}"`);
  return m[2] ? over(token(m[1]), Number(m[2]) / 100, under) : token(m[1]);
};

const chipClass = board.match(/className="(rounded-full [^"]*tabular-nums[^"]*)"/)[1];
const boardBg = token("board");
const chipBg = paint(chipClass, "bg", boardBg);

// Detail panel badges on the sheet (`bg-popover`), issue #29.
const pendingClass = prTab.match(/pr\.codex === "pending" && "([^"]*)"/)[1];
const roundClass = attemptsTab.match(/<span className="(rounded bg-foreground\/8 [^"]*)">\{round\.status\}/)[1];
const sheetBg = token("popover");
const badgeOn = (cls) => {
  const bg = paint(cls, "bg", sheetBg);
  return [paint(cls, "text", bg), bg];
};

const places = [
  ["PR tab codex pending badge", ...badgeOn(pendingClass)],
  ["attempts tab round status badge", ...badgeOn(roundClass)],
  ["column count chip", paint(chipClass, "text", chipBg), chipBg],
  ["empty column text", token("muted-foreground"), boardBg],
  ['done column "더 보기"', token("muted-foreground"), boardBg],
  ["muted text on bg-muted", token("muted-foreground"), token("muted")],
];

for (const [name, fg, bg] of places) {
  test(`light theme: ${name} keeps 4.5:1`, () => {
    const ratio = contrast(fg, bg);
    assert.ok(ratio >= 4.5, `${name} is ${ratio.toFixed(2)}:1`);
  });
}

// The light fix must not reach the dark theme: both badges keep their dark text color.
for (const [name, cls] of [["PR tab codex pending badge", pendingClass], ["attempts tab round status badge", roundClass]]) {
  test(`dark theme: ${name} keeps text-muted-foreground`, () => {
    assert.match(cls, /(?:^|\s)dark:text-muted-foreground(?=\s|$)/);
  });
}

// Browsers without color-mix() (Safari 15.4–16.1) get the badges' pre-mixed colors from the
// `@supports not (color: color-mix(...))` block instead of Tailwind's full-strength fallback, issues #37 and #45.
const topBar = readFileSync(new URL("../web/src/components/top-bar.tsx", import.meta.url), "utf8");
const dark = css.match(/\.dark\s*{([^}]*)}/)[1];
const darkToken = (name) => {
  const m = dark.match(new RegExp(`--${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`));
  assert.ok(m, `dark token --${name} is a plain oklch()`);
  return oklchToSrgb(...m.slice(1).map(Number));
};
const noMix = css.match(/@supports not \(color: color-mix\([^)]*\)\) {([\s\S]*?)\n}/);
const premixed = (selector, prop) => {
  assert.ok(noMix, "index.css has an @supports not (color: color-mix()) block");
  const rule = noMix[1].match(new RegExp(`(?:^|\\n)\\s*${selector.replace(/\./g, "\\.")}\\s*{([^}]*)}`));
  assert.ok(rule, `${selector} rule in the no-color-mix block`);
  const v = rule[1].match(new RegExp(`(?:^|[\\s;])${prop}:\\s*([^;]+);`))[1].trim();
  if (v.startsWith("var(")) return null;
  return v.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i).slice(1).map((x) => parseInt(x, 16) / 255);
};
const tabClass = topBar.match(/aria-label=\{`결정할 티켓[\s\S]*?className="([^"]*)"/)[1];

for (const [name, cls, premix] of [
  ["top tab count badge", tabClass, "premixed-tab-badge"],
  ["PR tab codex pending badge", pendingClass, "premixed-muted-badge"],
  ["attempts tab round status badge", roundClass, "premixed-muted-badge"],
]) {
  test(`${name} carries ${premix} for browsers without color-mix()`, () => {
    assert.match(cls, new RegExp(`(?:^|\\s)${premix}(?=\\s|$)`));
  });
}

const fallbackPlaces = [
  ["light", "top tab count badge", () => token("warn"), () => premixed(".premixed-tab-badge", "background-color")],
  ["dark", "top tab count badge", () => darkToken("warn"), () => premixed(".dark .premixed-tab-badge", "background-color")],
  ["light", "detail panel muted badges", () => premixed(".premixed-muted-badge", "color"), () => premixed(".premixed-muted-badge", "background-color")],
  ["dark", "detail panel muted badges", () => darkToken("muted-foreground"), () => premixed(".dark .premixed-muted-badge", "background-color")],
];
for (const [theme, name, fg, bg] of fallbackPlaces) {
  test(`without color-mix(), ${theme} theme: ${name} keeps 4.5:1`, () => {
    const ratio = contrast(fg(), bg());
    assert.ok(ratio >= 4.5, `${name} is ${ratio.toFixed(2)}:1`);
  });
}

// The pre-mixed colors are what `bg-foreground/8 text-foreground/70` paints on the sheet, not a new design.
test("without color-mix(), the muted badges paint what color-mix() paints (within one 8-bit step)", () => {
  const near = (got, want, what) =>
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) * 255 <= 1), `${what}: ${got.map((v) => Math.round(v * 255))} vs ${want.map((v) => Math.round(v * 255))}`);
  const [lightFg, lightBg] = badgeOn(pendingClass);
  near(premixed(".premixed-muted-badge", "background-color"), lightBg, "light background");
  near(premixed(".premixed-muted-badge", "color"), lightFg, "light text");
  near(premixed(".dark .premixed-muted-badge", "background-color"), over(darkToken("foreground"), 0.08, darkToken("popover")), "dark background");
});

// Same fallback for the board column count chip (`bg-foreground/8 text-foreground/70` on bg-board) and the
// attempts tab severity chip (`bg-foreground/8`, text stays --foreground, on the sheet), issue #48.
const severityClass = attemptsTab.match(/<span className="([^"]*)">\s*\{finding\.severity\}/)[1];

for (const [name, cls, premix] of [
  ["board column count chip", chipClass, "premixed-count-chip"],
  ["attempts tab severity chip", severityClass, "premixed-severity-chip"],
]) {
  test(`${name} carries ${premix} for browsers without color-mix()`, () => {
    assert.match(cls, new RegExp(`(?:^|\\s)${premix}(?=\\s|$)`));
  });
}

const chipFallbacks = [
  ["light", "board column count chip", () => premixed(".premixed-count-chip", "color"), () => premixed(".premixed-count-chip", "background-color")],
  ["dark", "board column count chip", () => premixed(".dark .premixed-count-chip", "color"), () => premixed(".dark .premixed-count-chip", "background-color")],
  ["light", "attempts tab severity chip", () => token("foreground"), () => premixed(".premixed-severity-chip", "background-color")],
  ["dark", "attempts tab severity chip", () => darkToken("foreground"), () => premixed(".dark .premixed-severity-chip", "background-color")],
];
for (const [theme, name, fg, bg] of chipFallbacks) {
  test(`without color-mix(), ${theme} theme: ${name} keeps 4.5:1`, () => {
    const ratio = contrast(fg(), bg());
    assert.ok(ratio >= 4.5, `${name} is ${ratio.toFixed(2)}:1`);
  });
}

// The pre-mixed chip colors are what color-mix() paints in both themes, not a new design.
test("without color-mix(), the count and severity chips paint what color-mix() paints (within one 8-bit step)", () => {
  const near = (got, want, what) =>
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) * 255 <= 1), `${what}: ${got.map((v) => Math.round(v * 255))} vs ${want.map((v) => Math.round(v * 255))}`);
  for (const [theme, sel, tok] of [["light", "", token], ["dark", ".dark ", darkToken]]) {
    const chipMix = over(tok("foreground"), 0.08, tok("board"));
    near(premixed(`${sel}.premixed-count-chip`, "background-color"), chipMix, `${theme} count chip background`);
    near(premixed(`${sel}.premixed-count-chip`, "color"), over(tok("foreground"), 0.7, chipMix), `${theme} count chip text`);
    near(premixed(`${sel}.premixed-severity-chip`, "background-color"), over(tok("foreground"), 0.08, tok("popover")), `${theme} severity chip background`);
  }
});

// Same fallback for the detail sheet's 거절 button (`variant="destructive"`: bg-destructive/N over the sheet, rest and
// hover) and the server view's stopped-service box (bg-destructive/5, border-destructive/30 over the page), issue #51.
// Their text keeps its solid token on both paths, so only the backgrounds (and the box's border) are pre-mixed.
const actions = readFileSync(new URL("../web/src/components/detail/actions.tsx", import.meta.url), "utf8");
const button = readFileSync(new URL("../web/src/components/ui/button.tsx", import.meta.url), "utf8");
const serverView = readFileSync(new URL("../web/src/components/server/server-view.tsx", import.meta.url), "utf8");
const destructiveClass = button.match(/destructive:\s*"([^"]*)"/)[1];
const stallClass = serverView.match(/<div role="alert" className="([^"]*)">/)[1];
// The alpha of `<prefix>-destructive/N` among the variant's classes, e.g. "dark:hover:bg" in the button → 0.2.
const alpha = (cls, prefix) => {
  const m = cls.match(new RegExp(`(?:^|\\s)${prefix}-destructive/(\\d+)(?=\\s|$)`));
  assert.ok(m, `${prefix}-destructive/N in "${cls}"`);
  return Number(m[1]) / 100;
};

test("the 거절 button carries premixed-reject-button for browsers without color-mix()", () => {
  assert.match(actions, /className=\{action === "reject" \? "premixed-reject-button" : undefined\}/);
});
test("the server view's stopped-service box carries premixed-stall-box for browsers without color-mix()", () => {
  assert.match(stallClass, /(?:^|\s)premixed-stall-box(?=\s|$)/);
});

const destructiveFallbacks = [];
for (const [theme, sel, tok] of [["light", "", token], ["dark", ".dark ", darkToken]]) {
  destructiveFallbacks.push(
    [theme, "거절 button", () => tok("destructive"), () => premixed(`${sel}.premixed-reject-button`, "background-color")],
    [theme, "거절 button on hover", () => tok("destructive"), () => premixed(`${sel}.premixed-reject-button:hover`, "background-color")],
    [theme, "stopped-service box title and labels", () => tok("foreground"), () => premixed(`${sel}.premixed-stall-box`, "background-color")],
    [theme, "stopped-service box systemctl line and states", () => tok("muted-foreground"), () => premixed(`${sel}.premixed-stall-box`, "background-color")],
  );
}
for (const [theme, name, fg, bg] of destructiveFallbacks) {
  test(`without color-mix(), ${theme} theme: ${name} keeps 4.5:1`, () => {
    const ratio = contrast(fg(), bg());
    assert.ok(ratio >= 4.5, `${name} is ${ratio.toFixed(2)}:1`);
  });
}

// The pre-mixed colors are what the classes paint through color-mix() in both themes, not a new design.
test("without color-mix(), the 거절 button and stopped-service box paint what color-mix() paints (within one 8-bit step)", () => {
  const near = (got, want, what) =>
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) * 255 <= 1), `${what}: ${got.map((v) => Math.round(v * 255))} vs ${want.map((v) => Math.round(v * 255))}`);
  for (const [theme, sel, tok, dark] of [["light", "", token, ""], ["dark", ".dark ", darkToken, "dark:"]]) {
    const red = tok("destructive");
    near(premixed(`${sel}.premixed-reject-button`, "background-color"), over(red, alpha(destructiveClass, `${dark}bg`), tok("popover")), `${theme} 거절 background`);
    near(premixed(`${sel}.premixed-reject-button:hover`, "background-color"), over(red, alpha(destructiveClass, `${dark}hover:bg`), tok("popover")), `${theme} 거절 hover background`);
    const box = over(red, alpha(stallClass, "bg"), tok("background"));
    near(premixed(`${sel}.premixed-stall-box`, "background-color"), box, `${theme} stopped-service box background`);
    // The border paints over the box's background as the browser stores it, and with its alpha, in 8 bits
    // (30% → 77/255); over the exact mix the model drifts just past one step from what Chromium paints.
    const boxPainted = premixed(`${sel}.premixed-stall-box`, "background-color");
    const borderAlpha = Math.round(alpha(stallClass, "border") * 255) / 255;
    near(premixed(`${sel}.premixed-stall-box`, "border-color"), over(red, borderAlpha, boxPainted), `${theme} stopped-service box border`);
  }
});

// Same fallback for the other two `variant="destructive"` buttons, issue #57: the reject dialog's `거절 보내기` (over the
// dialog footer, bg-muted/50 on bg-popover) and the top bar's `연결 끊김 · 다시 시도` (over the header, bg-background/N
// on the page's --background). The values are the pixels headless Chromium paints through color-mix().
const dialog = readFileSync(new URL("../web/src/components/ui/dialog.tsx", import.meta.url), "utf8");
const footerClass = dialog.match(/data-slot="dialog-footer"[\s\S]*?"([^"]*)"/)[1];
const headerClass = topBar.match(/<header className="([^"]*)"/)[1];
const offlineButton = topBar.match(/\{offline && \(\s*<Button ([^>]*)>/)[1];

test("the reject dialog's 거절 보내기 button carries premixed-reject-submit for browsers without color-mix()", () => {
  assert.match(actions, /<Button\s+type="submit"[^>]*className=\{action === "reject" \? "premixed-reject-submit" : undefined\}/);
});
test("the top bar's 연결 끊김 button carries premixed-offline-button for browsers without color-mix()", () => {
  assert.match(offlineButton, /variant="destructive"/);
  assert.match(offlineButton, /className="premixed-offline-button"/);
});

const moreDestructiveFallbacks = [];
for (const [theme, sel, tok] of [["light", "", token], ["dark", ".dark ", darkToken]]) {
  for (const [name, premix] of [["거절 보내기 button", "premixed-reject-submit"], ["연결 끊김 button", "premixed-offline-button"]]) {
    moreDestructiveFallbacks.push(
      [theme, name, () => tok("destructive"), () => premixed(`${sel}.${premix}`, "background-color")],
      [theme, `${name} on hover`, () => tok("destructive"), () => premixed(`${sel}.${premix}:hover`, "background-color")],
    );
  }
}
for (const [theme, name, fg, bg] of moreDestructiveFallbacks) {
  test(`without color-mix(), ${theme} theme: ${name} keeps 4.5:1`, () => {
    const ratio = contrast(fg(), bg());
    assert.ok(ratio >= 4.5, `${name} is ${ratio.toFixed(2)}:1`);
  });
}

// The pre-mixed colors are what the classes paint through color-mix(), not a new design. Chromium's pixels for these
// two buttons sit up to 2 8-bit steps from the sRGB model (1.8 at most, the header's backdrop-filter layer); a 5%
// alpha change moves them about 10.
test("without color-mix(), the 거절 보내기 and 연결 끊김 buttons paint what color-mix() paints (within two 8-bit steps)", () => {
  const near = (got, want, what) =>
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) * 255 <= 2), `${what}: ${got.map((v) => Math.round(v * 255))} vs ${want.map((v) => Math.round(v * 255))}`);
  const footerAlpha = footerClass.match(/(?:^|\s)bg-muted\/(\d+)(?=\s|$)/);
  assert.ok(footerAlpha, `bg-muted/N in "${footerClass}"`);
  // The header is --background over the page's --background, so either alpha (with or without backdrop-filter) leaves it.
  assert.match(headerClass, /(?:^|\s)bg-background\/\d+(?=\s|$)/);
  assert.match(headerClass, /(?:^|\s)supports-backdrop-filter:bg-background\/\d+(?=\s|$)/);
  for (const [theme, sel, tok, dark] of [["light", "", token, ""], ["dark", ".dark ", darkToken, "dark:"]]) {
    const red = tok("destructive");
    const footer = over(tok("muted"), Number(footerAlpha[1]) / 100, tok("popover"));
    const header = tok("background");
    for (const [state, prefix] of [["", "bg"], [":hover", "hover:bg"]]) {
      const a = alpha(destructiveClass, `${dark}${prefix}`);
      near(premixed(`${sel}.premixed-reject-submit${state}`, "background-color"), over(red, a, footer), `${theme} 거절 보내기${state} background`);
      near(premixed(`${sel}.premixed-offline-button${state}`, "background-color"), over(red, a, header), `${theme} 연결 끊김${state} background`);
    }
  }
});
