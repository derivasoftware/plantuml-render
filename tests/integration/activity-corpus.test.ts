import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { renderSvg } from "../../src/render/engine.js";
import { pumlToIr } from "../../src/render/frontend.js";
import { tops } from "./svg-geometry.js";

const CORPUS = join(import.meta.dirname, "..", "corpus", "activity");
const files = readdirSync(CORPUS).filter((f) => f.endsWith(".puml")).sort();
const source = (name: string) => readFileSync(join(CORPUS, name), "utf8");

describe("activity corpus", () => {
  it("holds a PlantUML reference beside every diagram", () => {
    const refs = new Set(readdirSync(join(CORPUS, "plantuml")));
    expect(files.length).toBeGreaterThanOrEqual(21);
    for (const f of files) expect(refs, f).toContain(f.replace(/\.puml$/, ".png"));
  });

  it("draws every diagram of the corpus the same way twice", async () => {
    for (const name of files) {
      const a = await renderSvg(await pumlToIr(source(name)));
      const b = await renderSvg(await pumlToIr(source(name)));
      expect(a.startsWith("<svg "), name).toBe(true);
      expect(a, name).toBe(b);
    }
  });

  it("starts every flow of the corpus at the top, no node above its start", async () => {
    const above: string[] = [];
    for (const name of files) {
      const ir = await pumlToIr(source(name));
      const start = ir.nodes.find((n) => n.kind === "start");
      if (!start) continue;
      const flow = new Set(ir.nodes.filter((n) => !["note", "container"].includes(n.kind)).map((n) => n.id));
      const y = tops(await renderSvg(ir));
      // Every flow node is measured, the start included, so a drawing the
      // reader no longer matches fails here instead of passing empty.
      expect([...flow].filter((id) => !y.has(id)), name).toEqual([]);
      for (const [id, top] of y) if (flow.has(id) && top < y.get(start.id)!) above.push(`${name}: ${id}`);
    }
    expect(above).toEqual([]);
  });
});
