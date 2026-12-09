import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { renderSvg } from "../../src/render/engine.js";
import { pumlToIr } from "../../src/render/frontend.js";
import { tops } from "./svg-geometry.js";

/** The flow corpora: activity diagrams, and state diagrams, which share
 * the flow layout (and its cycle breaking, PUML-128). A file is named by
 * its corpus and its name, e.g. `state/01-review-cycle.puml`. */
const ROOT = join(import.meta.dirname, "..", "corpus");
const CORPORA = ["activity", "state"];
const files = CORPORA.flatMap((c) =>
  readdirSync(join(ROOT, c))
    .filter((f) => f.endsWith(".puml"))
    .sort()
    .map((f) => `${c}/${f}`),
);
const source = (name: string) => readFileSync(join(ROOT, name), "utf8");

describe("activity corpus", () => {
  it("holds a PlantUML reference beside every diagram", () => {
    expect(files.filter((f) => f.startsWith("activity/")).length).toBeGreaterThanOrEqual(21);
    expect(files.filter((f) => f.startsWith("state/")).length).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      const [corpus, name] = f.split("/");
      expect(readdirSync(join(ROOT, corpus, "plantuml")), f).toContain(name.replace(/\.puml$/, ".png"));
    }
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
