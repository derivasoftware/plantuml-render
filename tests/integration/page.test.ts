import { describe, expect, it } from "vitest";

import { renderSvg } from "../../src/render/engine.js";
import { pumlToIr } from "../../src/render/frontend.js";
import { validateIr } from "../../src/render/ir.js";

const FURNITURE = "title The title\nheader the header\nfooter the footer\ncaption the caption\n";
const KINDS = {
  activity: "start\n:step;\nstop",
  class: "class Order\nclass Line\nOrder *-- Line",
  sequence: "participant Alice\nparticipant Bob\nAlice -> Bob : hi",
  state: "[*] --> Open\nOpen --> [*]",
};

/** The viewBox of an SVG and the y of every page text it draws. */
const read = (svg: string) => {
  const [minX, minY, width, height] = /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);
  const texts = [...svg.matchAll(/class="pr-page-(\w+)" x="(-?[\d.]+)" y="(-?[\d.]+)"[^>]*>([^<]*)</g)].map((m) => ({
    kind: m[1],
    x: Number(m[2]),
    y: Number(m[3]),
    text: m[4],
  }));
  return { minX, minY, width, height, texts };
};

describe("page furniture (PUML-130)", () => {
  it("draws the title, header, footer and caption of an activity, a class, a sequence and a state diagram", async () => {
    for (const [kind, body] of Object.entries(KINDS)) {
      const svg = await renderSvg(await pumlToIr(`@startuml\n${FURNITURE}${body}\n@enduml\n`));
      const { minX, minY, width, height, texts } = read(svg);
      expect(texts.map((t) => [t.kind, t.text]), kind).toEqual([
        ["header", "the header"],
        ["title", "The title"],
        ["caption", "the caption"],
        ["footer", "the footer"],
      ]);
      for (const t of texts) {
        expect(t.y - 10, `${kind} ${t.kind}`).toBeGreaterThanOrEqual(minY);
        expect(t.y, `${kind} ${t.kind}`).toBeLessThanOrEqual(minY + height);
        expect(t.x, `${kind} ${t.kind}`).toBeGreaterThanOrEqual(minX);
        expect(t.x, `${kind} ${t.kind}`).toBeLessThanOrEqual(minX + width);
      }
    }
  });

  it("puts the title above the drawing and the caption below it", async () => {
    const svg = await renderSvg(await pumlToIr(`@startuml\n${FURNITURE}${KINDS.activity}\n@enduml\n`));
    const { texts } = read(svg);
    const start = Number(/data-id="start-1" class="pr-start"><circle cx="[\d.]+" cy="(-?[\d.]+)"/.exec(svg)![1]);
    const end = Number(/class="pr-end[^"]*"><circle class="pr-ring" cx="[\d.]+" cy="(-?[\d.]+)"/.exec(svg)![1]);
    expect(texts.find((t) => t.kind === "title")!.y).toBeLessThan(start);
    expect(texts.find((t) => t.kind === "caption")!.y).toBeGreaterThan(end);
  });

  it("validates a document with a page, and draws a document without one with no page at all", async () => {
    const ir = await pumlToIr(`@startuml\n${FURNITURE}${KINDS.class}\n@enduml\n`);
    expect(() => validateIr(JSON.parse(JSON.stringify(ir)))).not.toThrow();
    const bare = await renderSvg(await pumlToIr(`@startuml\n${KINDS.class}\n@enduml\n`));
    expect(bare).not.toContain(`<g class="pr-page">`);
  });
});
