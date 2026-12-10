/**
 * Guards the A · Cinema design tokens in styles.css (BAD-660):
 * - every text/background pair in the token doc meets WCAG 2.1 AA (4.5:1),
 *   in both the dark and the light theme;
 * - the two copies of the light theme (manual toggle and system preference)
 *   cannot drift apart;
 * - the retired amber accent does not come back.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// vitest runs from the repo root (vitest.config.ts); jsdom rewrites
// import.meta.url, so resolve from cwd instead.
const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

/** Custom properties declared directly in the first block opened by `selector`. */
function blockVars(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block for ${selector}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (; end < css.length; end++) {
    if (css[end] === "{") depth++;
    else if (css[end] === "}" && --depth === 0) break;
  }
  const body = css.slice(open + 1, end).replace(/\/\*[\s\S]*?\*\//g, "");
  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const dark = blockVars(":root");
const lightOverrides = blockVars(':root[data-theme="light"]');
const light = { ...dark, ...lightOverrides };

/** Foreground / background pairs from the token doc, plus the ones the app
 *  leans on most (secondary text and accent links on cards). */
const PAIRS: Array<[string, string]> = [
  ["--text-1", "--bg-0"],
  ["--text-2", "--bg-1"],
  ["--text-3", "--bg-1"],
  ["--accent", "--bg-0"],
  ["--on-accent", "--accent"],
  ["--text-1", "--bg-2"],
  ["--text-2", "--bg-2"],
  ["--text-3", "--bg-2"],
  ["--accent", "--bg-1"],
  ["--accent", "--bg-2"],
  ["--accent-2", "--bg-0"],
  ["--on-accent", "--accent-hover"],
  // Status colours are used as text (Requests status badges, error messages)
  // on any surface, so check them against every background (BAD-761).
  ...(["--success", "--error"] as const).flatMap((fg) =>
    (["--bg-0", "--bg-1", "--bg-2", "--bg-3"] as const).map(
      (bg): [string, string] => [fg, bg],
    ),
  ),
];

describe("Cinema tokens", () => {
  it("matches the doc's dark palette", () => {
    expect(dark).toMatchObject({
      "--bg-0": "#0b0a14",
      "--bg-1": "#110f1e",
      "--bg-2": "#191729",
      "--bg-3": "#231f38",
      "--border": "#2d2947",
      "--text-1": "#f3f1ff",
      "--text-2": "#b9b5d6",
      "--text-3": "#8e89ad",
      "--accent": "#9a8cff",
      "--accent-2": "#3dd6f5",
      "--on-accent": "#0b0a14",
    });
  });

  it("maps the legacy names onto the Cinema tokens", () => {
    expect(dark["--bg-primary"]).toBe("var(--bg-0)");
    expect(dark["--bg-secondary"]).toBe("var(--bg-1)");
    expect(dark["--bg-card"]).toBe("var(--bg-2)");
    expect(dark["--text-primary"]).toBe("var(--text-1)");
    expect(dark["--text-secondary"]).toBe("var(--text-2)");
  });

  it.each([
    ["dark", dark],
    ["light", light],
  ] as const)("%s theme: --accent-rgb matches --accent", (_name, vars) => {
    const hex = vars["--accent"].replace("#", "");
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    expect(vars["--accent-rgb"]).toBe(rgb.join(" "));
  });

  for (const [name, vars] of [
    ["dark", dark],
    ["light", light],
  ] as const) {
    it.each(PAIRS)(`${name} theme: %s on %s meets AA (4.5:1)`, (fg, bg) => {
      expect(vars[fg], fg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(vars[bg], bg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrast(vars[fg], vars[bg])).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("keeps the system-preference light block identical to the manual one", () => {
    const mq = css.indexOf("@media (prefers-color-scheme: light)");
    const sysBlock = css.indexOf(':root:not([data-theme="dark"]) {');
    expect(mq).toBeGreaterThan(-1);
    expect(sysBlock).toBeGreaterThan(mq);
    expect(blockVars(':root:not([data-theme="dark"])')).toEqual(lightOverrides);
  });

  it("has no amber left", () => {
    // Built from parts so `grep -ri <amber hex> src` stays empty.
    const amberHex = ["e5", "a0", "0d"].join("");
    expect(css.toLowerCase()).not.toContain(amberHex);
    expect(css).not.toMatch(/229,\s*160,\s*13/);
  });
});

describe("contrast()", () => {
  it("reproduces the token doc's ratios", () => {
    expect(contrast("#F3F1FF", "#0B0A14")).toBeCloseTo(17.6, 1);
    expect(contrast("#8E89AD", "#110F1E")).toBeCloseTo(5.7, 1);
    expect(contrast("#0B0A14", "#9A8CFF")).toBeCloseTo(7.1, 1);
  });
});
