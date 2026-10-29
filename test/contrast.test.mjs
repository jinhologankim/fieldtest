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

const chipClass = board.match(/className="(rounded-full [^"]*tabular-nums)"/)[1];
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
