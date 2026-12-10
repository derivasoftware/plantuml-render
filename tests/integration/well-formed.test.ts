import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { renderFile } from "../../src/render/cli.js";

const ROOT = join(import.meta.dirname, "..", "..");

/** Every PlantUML file the repository keeps: the activity and state corpus
 * and its own design (class, component, sequence …), so every diagram kind
 * and every producer is drawn. */
const SOURCES = execFileSync("git", ["ls-files", "*.puml"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter(Boolean);

/** Characters XML 1.0 does not allow anywhere, not even escaped. */
const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

/** Why a document is not well-formed XML, or nothing: no forbidden
 * character, every attribute quoted and named once per element, every
 * entity one XML knows, and every element closed in order. */
function notWellFormed(xml: string): string | undefined {
  const bad = FORBIDDEN.exec(xml);
  if (bad) return `character U+${bad[0].charCodeAt(0).toString(16).padStart(4, "0")} at ${bad.index}`;
  const body = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "");
  const open: string[] = [];
  let at = 0;
  for (const m of body.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g)) {
    const text = body.slice(at, m.index);
    if (/[<]/.test(text)) return `a stray '<' before ${m.index}`;
    const entity = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/.exec(text + m[3]);
    if (entity) return `an unknown entity near ${m.index}`;
    at = m.index + m[0].length;
    const [, close, name, attrs, self] = m;
    // the same attribute twice on one element (w2:pC on !82: the coloured markers' rewrite could do it)
    const names = [...attrs.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map((a) => a[1]);
    const twice = names.find((a, i) => names.indexOf(a) !== i);
    if (twice) return `${twice} twice on <${name}> at ${m.index}`;
    if (close) {
      if (open.pop() !== name) return `</${name}> closes the wrong element at ${m.index}`;
    } else if (!self) open.push(name);
  }
  if (/[<]/.test(body.slice(at))) return "a tag that does not parse";
  if (open.length) return `<${open[open.length - 1]}> is never closed`;
  return undefined;
}

describe("well-formed output (PUML-137)", () => {
  it("draws every PlantUML file of the repository as well-formed XML", async () => {
    expect(SOURCES.length).toBeGreaterThan(40);
    for (const file of SOURCES) {
      const svg = await renderFile(join(ROOT, file), {}, () => undefined);
      expect(notWellFormed(svg), file).toBeUndefined();
    }
  });

  it("tells a document that XML refuses", () => {
    expect(notWellFormed('<svg a="1"><g/><text>a &amp; b</text></svg>')).toBeUndefined();
    expect(notWellFormed('<svg><g data-id="\u0000start"/></svg>')).toMatch(/U\+0000/);
    expect(notWellFormed("<svg><g></svg>")).toMatch(/wrong element/);
    expect(notWellFormed("<svg><text>a & b</text></svg>")).toMatch(/entity/);
    expect(notWellFormed("<svg>")).toMatch(/never closed/);
    expect(notWellFormed('<svg><marker id="a" id="b"/></svg>')).toMatch(/id twice on <marker>/);
    expect(notWellFormed('<svg><a href="x?id=1&amp;id=2" id="a"/></svg>')).toBeUndefined();
  });
});
