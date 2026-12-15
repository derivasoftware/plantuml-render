import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { breaks, flowLayout, layout, loopExits, renderSvg, routesCross, segmentCrosses } from "../../src/render/engine.js";
import { pumlToIr } from "../../src/render/frontend.js";
import { type RenderIr, validateIr } from "../../src/render/ir.js";
import { tops } from "./svg-geometry.js";

const kinds = (ir: RenderIr) => ir.nodes.map((n) => n.kind);
const flows = (ir: RenderIr) =>
  ir.edges.filter((e) => e.kind === "flow").map((e) => `${e.from}>${e.to}${e.label ? ":" + e.label : ""}`);

const ISSUE = "@startuml demo2\nstart\n:Read input;\nif (valid?) then (yes)\n  :Process;\nelse (no)\n  :Reject;\nendif\nstop\n@enduml\n";

describe("activity frontend", () => {
  it("folds if/elseif/else with branch labels into chained decisions", async () => {
    const ir = await pumlToIr(
      "@startuml\nstart\n:a;\nif (x?) then (yes)\n  :b;\nelseif (y?) then (maybe)\n  :c;\nelse (no)\n  :d;\nendif\n:e;\nstop\n@enduml\n",
    );
    expect(kinds(ir)).toEqual(["start", "action", "decision", "action", "decision", "action", "action", "decision", "action", "end"]);
    expect(flows(ir)).toEqual([
      "start-1>action-1",
      "action-1>decision-1",
      "decision-1>action-2:yes",
      "decision-1>decision-2",
      "decision-2>action-3:maybe",
      "decision-2>action-4:no",
      "action-2>merge-1",
      "action-3>merge-1",
      "action-4>merge-1",
      "merge-1>action-5",
      "action-5>stop-1",
    ]);
    expect(ir.nodes.find((n) => n.id === "decision-1")!.label).toBe("x?");
  });

  it("turns while with break and repeat with backward into back edges", async () => {
    const ir = await pumlToIr(
      "@startuml\nstart\nwhile (more?) is (yes)\n  :step;\n  if (bad?) then (yes)\n    break\n  endif\nendwhile (no)\nrepeat :init;\n  :work;\n  backward:undo;\nrepeat while (again?) is (yes) not (no)\nstop\n@enduml\n",
    );
    expect(flows(ir)).toEqual(
      expect.arrayContaining([
        "decision-1>action-1:yes",
        "decision-2>decision-1",
        "decision-1>merge-1:no",
        "decision-2>merge-1:yes",
        "merge-1>action-2",
        "action-3>decision-3",
        "decision-3>action-4:yes",
        "action-4>action-2",
        "decision-3>stop-1:no",
      ]),
    );
  });

  it("draws fork and join as bars, converges end merge and split, and branches a switch", async () => {
    const ir = await pumlToIr(
      "@startuml\nstart\nfork\n  :a;\nfork again\n  :b;\nend fork\nfork\n  :c;\nfork again\n  :d;\nend merge\nsplit\n  :e;\nsplit again\n  :f;\nend split\nswitch (m?)\ncase (1)\n  :g;\ncase (2)\n  :h;\nendswitch\nstop\n@enduml\n",
    );
    expect(ir.nodes.filter((n) => n.kind === "bar").map((n) => n.classifier)).toEqual(["fork", "join", "fork", "split", "split"]);
    expect(flows(ir)).toEqual(
      expect.arrayContaining([
        "fork-1>action-1",
        "fork-1>action-2",
        "action-1>join-1",
        "action-2>join-1",
        "join-1>fork-2",
        "action-3>merge-1",
        "action-4>merge-1",
        "merge-1>split-1",
        "split-1>action-5",
        "split-1>action-6",
        "action-5>split-2",
        "action-6>split-2",
        "split-2>decision-1",
        "decision-1>action-7:1",
        "decision-1>action-8:2",
        "action-7>merge-2",
        "action-8>merge-2",
        "merge-2>stop-1",
      ]),
    );
  });

  it("assigns lanes and partitions, attaches notes, labels arrows and stops the flow at kill", async () => {
    const ir = await pumlToIr(
      "@startuml Flow\n|Customer|\nstart\n:Browse;\n-> picked;\n|Shop|\npartition Billing {\n  :Charge;\n  note right: nightly\n}\n|Customer|\n:Receive;\nkill\n:Unreachable;\n@enduml\n",
    );
    expect(ir.title).toBe("Flow");
    const lanes = ir.nodes.filter((n) => n.classifier === "swimlane");
    expect(lanes.map((n) => n.label)).toEqual(["Customer", "Shop"]);
    const by = (id: string) => ir.nodes.find((n) => n.id === id)!;
    expect(by("action-1")).toMatchObject({ label: "Browse", parent: "lane-1" });
    expect(by("partition-1")).toMatchObject({ kind: "container", classifier: "partition", label: "Billing", parent: "lane-2" });
    expect(by("action-2")).toMatchObject({ label: "Charge", parent: "partition-1" });
    expect(by("note-1")).toMatchObject({ kind: "note", label: "nightly", parent: "partition-1" });
    expect(ir.edges).toContainEqual({ from: "note-1", to: "action-2", kind: "attachment" });
    expect(flows(ir)).toContain("action-1>action-2:picked");
    expect(by("action-3")).toMatchObject({ label: "Receive", parent: "lane-1" });
    expect(flows(ir).some((f) => f.endsWith(">action-4"))).toBe(false);
  });

  it("validates against the schema and leaves class diagrams alone", async () => {
    const ir = await pumlToIr(ISSUE);
    expect(validateIr(JSON.parse(JSON.stringify(ir))).notice).toBeUndefined();
    const cls = await pumlToIr("@startuml\nclass A\nclass B\nA --> B\n@enduml\n");
    expect(kinds(cls)).toEqual(["box", "box"]);
    const legacy = await pumlToIr('@startuml\nif "legacy" then\n  -->[true] "act"\nendif\n@enduml\n');
    expect(legacy.notice).toMatch(/^Legacy-syntax activity diagram/);
  });
});

describe("activity drawing", () => {
  it("draws the shapes with their classes and the solid flow arrowhead", async () => {
    const svg = await renderSvg(await pumlToIr(ISSUE));
    expect(svg).toContain('class="pr-start"');
    expect(svg).toContain('class="pr-action"');
    expect(svg).toContain('class="pr-decision"');
    expect(svg).toContain('class="pr-end pr-classifier-stop"');
    expect(svg).toContain('rx="10"');
    expect(svg).toContain("tri-solid");
    expect(svg).toContain(">valid?<");
  });

  it("is byte-deterministic for a flow with loops and lanes", async () => {
    const src =
      "@startuml\n|A|\nstart\nwhile (more?) is (yes)\n  :step;\nendwhile (no)\n|B|\nfork\n  :x;\nfork again\n  :y;\nend fork\nstop\n@enduml\n";
    const a = await renderSvg(await pumlToIr(src));
    const b = await renderSvg(await pumlToIr(src));
    expect(a).toBe(b);
  });
});

describe("swimlane layout", () => {
  const boxes = (svg: string) => {
    const out: { id: string; cls: string; x: number; y: number; w: number }[] = [];
    const re = /<g id="[^"]*" data-id="([^"]*)" class="([^"]*)"[^>]*>(?:<title>[^<]*<\/title>)?<rect x="(-?[\d.]+)" y="(-?[\d.]+)" width="([\d.]+)"/g;
    for (const m of svg.matchAll(re)) out.push({ id: m[1], cls: m[2], x: Number(m[3]), y: Number(m[4]), w: Number(m[5]) });
    return out;
  };

  it("lays lanes out as disjoint columns in declaration order, nodes inside their lane, chains straight", async () => {
    const ir = await pumlToIr(
      "@startuml\n|A|\nstart\n:one;\n:two;\n|B|\n:three;\nif (ok?) then (yes)\n  :four;\nelse (no)\n  :five;\nendif\n|A|\n:six;\nstop\n@enduml\n",
    );
    const svg = await renderSvg(ir);
    const all = boxes(svg);
    const lanes = all.filter((b) => b.cls.includes("pr-classifier-swimlane")).sort((a, b) => a.x - b.x);
    expect(lanes.map((l) => l.id)).toEqual(["lane-1", "lane-2"]);
    expect(lanes[0].x + lanes[0].w).toBeLessThanOrEqual(lanes[1].x);
    const laneOf = new Map(ir.nodes.filter((n) => n.parent).map((n) => [n.id, n.parent!]));
    for (const b of all.filter((b) => b.cls === "pr-action")) {
      const lane = lanes.find((l) => l.id === laneOf.get(b.id))!;
      expect(b.x).toBeGreaterThanOrEqual(lane.x);
      expect(b.x + b.w).toBeLessThanOrEqual(lane.x + lane.w);
    }
    const one = all.find((b) => b.id === "action-1")!;
    const two = all.find((b) => b.id === "action-2")!;
    expect(one.x + one.w / 2).toBe(two.x + two.w / 2);
    expect(two.y).toBeGreaterThan(one.y);
    expect(svg).toContain('class="pr-edge pr-edge-flow"');
  });
});

describe("activity loops (PUML-128)", () => {
  const top = async (src: string) => tops(await renderSvg(await pumlToIr(src)));

  it("draws a while right-way up, start then decision then body", async () => {
    const y = await top("@startuml\nstart\nwhile (more?) is (yes)\n  :step;\nendwhile (no)\n:done;\nstop\n@enduml\n");
    expect(y.get("start-1")!).toBeLessThan(y.get("decision-1")!);
    expect(y.get("decision-1")!).toBeLessThan(y.get("action-1")!);
  });

  it("draws a repeat with backward right-way up, start then body then decision", async () => {
    const y = await top(
      "@startuml\nstart\nrepeat :ask;\n  :check;\nbackward :warn;\nrepeat while (bad?) is (yes) not (no)\n:save;\nstop\n@enduml\n",
    );
    expect(y.get("start-1")!).toBeLessThan(y.get("action-1")!);
    expect(y.get("action-1")!).toBeLessThan(y.get("action-2")!);
    expect(y.get("action-2")!).toBeLessThan(y.get("decision-1")!);
  });

  it("labels a loop's way back with its 'is' label once, and its exit only with 'not'", async () => {
    const labelled = (ir: RenderIr, label: string) => ir.edges.filter((e) => e.label === label).length;
    const repeat = await pumlToIr("@startuml\nstart\nrepeat\n  :body;\nrepeat while (changed?) is (yes)\n:next;\nstop\n@enduml\n");
    expect(labelled(repeat, "yes")).toBe(1);
    expect(flows(repeat)).toContain("decision-1>action-2");
    const both = await pumlToIr("@startuml\nstart\nrepeat\n  :body;\nrepeat while (changed?) is (yes) not (no)\n:next;\nstop\n@enduml\n");
    expect(labelled(both, "yes")).toBe(1);
    expect(flows(both)).toContain("decision-1>action-2:no");
    const loop = await pumlToIr("@startuml\nstart\nwhile (more?) is (yes)\n  :step;\nendwhile\n:next;\nstop\n@enduml\n");
    expect(labelled(loop, "yes")).toBe(1);
    expect(flows(loop)).toContain("decision-1>action-2");
  });
});

describe("activity merges (PUML-129)", () => {
  const into = (ir: RenderIr, id: string) => ir.edges.filter((e) => e.kind === "flow" && e.to === id).map((e) => e.from);
  const byLabel = (ir: RenderIr, label: string) => ir.nodes.find((n) => n.label === label)!.id;

  it("rejoins the branches of an if, a switch and an end merge at one merge diamond each", async () => {
    const ir = await pumlToIr(
      "@startuml\nstart\nif (a?) then (yes)\n  :b;\nelse (no)\n  :c;\nendif\n:d;\nswitch (e?)\ncase (1)\n  :f;\ncase (2)\n  :g;\nendswitch\n:h;\nfork\n  :i;\nfork again\n  :j;\nend merge\n:k;\nstop\n@enduml\n",
    );
    const merges = ir.nodes.filter((n) => n.classifier === "merge");
    expect(merges.map((n) => [n.kind, n.label])).toEqual([["decision", ""], ["decision", ""], ["decision", ""]]);
    for (const [after, branches] of [["d", ["b", "c"]], ["h", ["f", "g"]], ["k", ["i", "j"]]] as const) {
      const [merge] = into(ir, byLabel(ir, after));
      expect(ir.nodes.find((n) => n.id === merge)!.classifier, after).toBe("merge");
      expect(into(ir, merge).sort(), after).toEqual(branches.map((b) => byLabel(ir, b)).sort());
    }
  });

  it("enters a repeat's way back at its own diamond, never at the node before the loop", async () => {
    const ir = await pumlToIr(
      "@startuml\nstart\nfork\n  :a;\nfork again\n  :b;\nend fork\nrepeat\n  :body;\nrepeat while (again?) is (yes)\nstop\n@enduml\n",
    );
    const entry = ir.nodes.find((n) => n.classifier === "merge")!;
    expect(into(ir, entry.id).sort()).toEqual([byLabel(ir, "again?"), "join-1"].sort());
    expect(into(ir, "join-1")).not.toContain(byLabel(ir, "again?"));
    expect(into(ir, byLabel(ir, "body"))).toEqual([entry.id]);
  });

  it("meets a break and the loop's exit at a merge before what follows the loop", async () => {
    const ir = await pumlToIr(
      "@startuml\nstart\nrepeat\n  :read;\n  if (eof?) then (yes)\n    break\n  endif\n  :work;\nrepeat while (more?) is (yes) not (no)\n:close;\nstop\n@enduml\n",
    );
    const [merge] = into(ir, byLabel(ir, "close"));
    expect(ir.nodes.find((n) => n.id === merge)!.classifier).toBe("merge");
    expect(into(ir, merge).sort()).toEqual([byLabel(ir, "eof?"), byLabel(ir, "more?")].sort());
  });
});

describe("activity flow back to the axis (PUML-135)", () => {
  const centres = (svg: string) => {
    const out = new Map<string, number>();
    for (const m of svg.matchAll(/data-id="([^"]*)" class="pr-action"><rect x="(-?[\d.]+)" y="-?[\d.]+" width="([\d.]+)"/g)) out.set(m[1], Number(m[2]) + Number(m[3]) / 2);
    for (const m of svg.matchAll(/data-id="([^"]*)" class="pr-decision[^"]*"><path d="M(-?[\d.]+),/g)) out.set(m[1], Number(m[2]));
    return out;
  };
  const SRC = "@startuml\nstart\n:read;\nif (has item?) then (yes)\n  :load the work item;\nelse (no)\n  :fail;\n  stop\nendif\n:go on;\nstop\n@enduml\n";

  it("draws the flow after an if whose other branch stops back under the decision", async () => {
    const ir = await pumlToIr(SRC);
    const x = centres(await renderSvg(ir));
    const id = (label: string) => ir.nodes.find((n) => n.label === label)!.id;
    const decision = x.get(id("has item?"))!;
    expect(Math.abs(x.get(id("go on"))! - decision)).toBeLessThan(Math.abs(x.get(id("load the work item"))! - decision));
  });

  it("never draws the hint, the flow edges are all the edges drawn", async () => {
    const ir = await pumlToIr(SRC);
    expect(ir.nodes.filter((n) => n.under)).toHaveLength(1);
    const svg = await renderSvg(ir);
    expect([...svg.matchAll(/class="pr-edge pr-edge-flow"/g)]).toHaveLength(ir.edges.filter((e) => e.kind === "flow").length);
  });

  it("accepts the hint in a document given as render-IR, and ignores one that names another container", async () => {
    const doc = {
      ir: 1,
      nodes: [
        { id: "a", kind: "action", label: "a" },
        { id: "lane", kind: "container", label: "lane", classifier: "partition" },
        { id: "b", kind: "action", label: "b", parent: "lane", under: "a" },
      ],
      edges: [{ from: "a", to: "b", kind: "flow" }],
    };
    expect(() => validateIr(doc)).not.toThrow();
    const svg = await renderSvg(validateIr(doc));
    expect(svg).toContain('data-id="b"');
  });
});

describe("activity elseif row (PUML-131)", () => {
  const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "02-if-elseif-else.puml"), "utf8");
  const middles = (svg: string) => {
    const out = new Map<string, number>();
    for (const m of svg.matchAll(/data-id="([^"]*)" class="pr-action"><rect x="-?[\d.]+" y="(-?[\d.]+)" width="[\d.]+" height="([\d.]+)"/g)) out.set(m[1], Number(m[2]) + Number(m[3]) / 2);
    for (const m of svg.matchAll(/data-id="([^"]*)" class="pr-decision[^"]*"><path d="M-?[\d.]+,(-?[\d.]+)/g)) out.set(m[1], Number(m[2]));
    return out;
  };

  it("draws an elseif chain on one row and its branch actions on the next", async () => {
    const ir = await pumlToIr(SRC);
    const y = middles(await renderSvg(ir));
    const rowOf = (ids: string[]) => new Set(ids.map((id) => y.get(id)));
    const chain = ir.nodes.filter((n) => n.kind === "decision" && n.classifier !== "merge").map((n) => n.id);
    expect(chain).toHaveLength(3);
    expect(rowOf(chain).size).toBe(1);
    const actions = ["Parar", "Frenar", "Seguir", "Esperar"].map((l) => ir.nodes.find((n) => n.label === l)!.id);
    expect(rowOf(actions).size).toBe(1);
  });

  it("draws the edge from one elseif decision to the next straight across, left to right", async () => {
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    const [a, b] = ir.nodes.filter((n) => n.beside).map((n) => [n.beside!, n.id]);
    for (const [from, to] of [a, b]) {
      const d = svg.match(new RegExp(`data-from="${from}" data-to="${to}"><path class="pr-edge-hit" d="([^"]*)"`))![1];
      const pts = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      expect(new Set(pts.map((p) => p[1])).size).toBe(1);
      expect(pts.at(-1)![0]).toBeGreaterThan(pts[0][0]);
    }
  });

  it("accepts the beside hint in a document given as render-IR, and keeps a chain inside a container drawable", async () => {
    const doc = {
      ir: 1,
      nodes: [
        { id: "a", kind: "decision", label: "a?" },
        { id: "b", kind: "decision", label: "b?", beside: "a" },
        { id: "lane", kind: "container", label: "lane", classifier: "partition" },
        { id: "c", kind: "decision", label: "c?", parent: "lane" },
        { id: "d", kind: "decision", label: "d?", parent: "lane", beside: "c" },
      ],
      edges: [
        { from: "a", to: "b", kind: "flow" },
        { from: "b", to: "c", kind: "flow" },
        { from: "c", to: "d", kind: "flow" },
      ],
    };
    const svg = await renderSvg(validateIr(doc));
    for (const id of ["a", "b", "c", "d"]) expect(svg).toContain(`data-id="${id}"`);
    expect([...svg.matchAll(/class="pr-edge pr-edge-flow"/g)]).toHaveLength(3);
  });
});

describe("activity notes (PUML-132)", () => {
  const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "16-notes.puml"), "utf8");

  it("draws a note on the side its node names, in that node's row", async () => {
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    const at = (label: string) => {
      const id = ir.nodes.find((n) => n.label === label)!.id;
      const m = svg.match(new RegExp(`data-id="${id}"[^>]*>[\\s\\S]*?<(?:rect|path)[^>]*?(?:x="(-?[\\d.]+)" y="(-?[\\d.]+)" width="([\\d.]+)" height="([\\d.]+)"|d="M(-?[\\d.]+),(-?[\\d.]+))`))!;
      return m[1] !== undefined ? { x: Number(m[1]), mid: Number(m[2]) + Number(m[4]) / 2 } : { x: Number(m[5]), mid: Number(m[6]) };
    };
    const leer = at("Leer");
    const right = at("una nota corta");
    expect(right.x).toBeGreaterThan(leer.x);
    const procesar = at("Procesar");
    const left = at("una nota\nde varias líneas");
    expect(left.x).toBeLessThan(procesar.x);
    expect(at("flotante").x).toBeGreaterThan(procesar.x);
    // in the node's row: the note's middle is nearer its node's than the next node's
    expect(Math.abs(right.mid - leer.mid)).toBeLessThan(Math.abs(right.mid - procesar.mid));
    expect(Math.abs(left.mid - procesar.mid)).toBeLessThan(Math.abs(left.mid - leer.mid));
  });

  it("draws every line of a note and a floating note without a connector", async () => {
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    for (const line of ["una nota", "de varias líneas", "flotante"]) expect(svg).toContain(`>${line}<`);
    const floating = ir.nodes.find((n) => n.label === "flotante")!.id;
    expect(svg).not.toContain(`data-from="${floating}"`);
    expect(svg).not.toContain(`data-to="${floating}"`);
  });

  it("accepts the before hint in a document given as render-IR", async () => {
    const doc = {
      ir: 1,
      nodes: [
        { id: "a", kind: "action", label: "a" },
        { id: "n", kind: "note", label: "n", before: "a" },
      ],
      edges: [{ from: "n", to: "a", kind: "attachment" }],
    };
    const svg = await renderSvg(validateIr(doc));
    expect(svg).toContain('data-id="n"');
  });
});

describe("branches that rejoin at a merge (PUML-140)", () => {
  const CORPUS = "@startuml\nstart\nif (¿Rojo?) then (sí)\n  :Parar;\nelseif (¿Ámbar?) then (sí)\n  :Frenar;\nelseif (¿Verde?) then (sí)\n  :Seguir;\nelse (no)\n  :Esperar;\nendif\n:Fin del cruce;\nstop\n@enduml\n";
  it("meet on one bar above the merge diamond, and one arrowhead enters it", async () => {
    const svg = await renderSvg(await pumlToIr(CORPUS));
    const into = [...svg.matchAll(/<g class="pr-edge-group" data-from="([^"]*)" data-to="merge-1"[^>]*>(?:<title>[^<]*<\/title>)?<path class="pr-edge-hit" d="([^"]*)"\/><path class="pr-edge pr-edge-flow" d="[^"]*"( marker-end="[^"]*")?\/>/g)];
    expect(into).toHaveLength(4);
    expect(into.filter((m) => m[3])).toHaveLength(1);
    // every branch reaches the same height, the bar, before the merge
    const bars = new Set(into.map((m) => [...m[2].matchAll(/L(-?[\d.]+),(-?[\d.]+)/g)].map((p) => Number(p[2]))[0]));
    expect(bars.size).toBe(1);
    expect(tops(svg).get("merge-1")! - [...bars][0]).toBeGreaterThan(0);
  });
});

describe("a break's branch that cannot drop straight to the merge (PUML-143)", () => {
  it("joins the others on the level its own route already runs, and one arrowhead enters the merge", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "08-repeat-break.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    const last = ir.nodes.filter((n) => n.classifier === "merge").at(-1)!.id;
    const into = [...svg.matchAll(new RegExp(`data-to="${last}"[^>]*>(?:<title>[^<]*</title>)?<path class="pr-edge-hit" d="([^"]*)"/><path class="pr-edge pr-edge-flow" d="[^"]*"( marker-end="[^"]*")?/>`, "g"))];
    expect(into).toHaveLength(2);
    expect(into.filter((m) => m[2])).toHaveLength(1);
    // both reach the same level before the merge
    const levels = into.map((m) => {
      const ys = [...m[1].matchAll(/L(-?[\d.]+),(-?[\d.]+)/g)].map((p) => Number(p[2]));
      return m[2] ? ys[ys.length - 2] : ys[ys.length - 1];
    });
    expect(new Set(levels).size).toBe(1);
  });
});

describe("a loop's way back (PUML-141)", () => {
  const edgePath = (svg: string, from: string, to: string) =>
    new RegExp(`data-from="${from}" data-to="${to}"[^>]*>(?:<title>[^<]*</title>)?<path class="pr-edge-hit" d="([^"]*)"`).exec(svg)?.[1] ?? "";
  const pts = (d: string) => [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  const box = (svg: string, id: string) => {
    const m = new RegExp(`data-id="${id}"[^>]*>(?:<title>[^<]*</title>)?<path [^>]*d="([^"]*)"`).exec(svg)!;
    const p = pts(m[1].replace(/(^|\s)(-?[\d.]+),/g, "$1L$2,"));
    return { x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)) };
  };

  it("leaves a while's body from below and enters its decision from the side, not where the loop leaves", async () => {
    const ir = await pumlToIr("@startuml\nstart\nwhile (¿Quedan comentarios?) is (sí)\n  :Reescribir comentario;\nendwhile (no)\n:Informar;\nstop\n@enduml\n");
    const svg = await renderSvg(ir);
    const back = pts(edgePath(svg, "action-1", "decision-1"));
    const d = box(svg, "decision-1");
    const end = back[back.length - 1];
    expect(end.y).toBe(Math.round((d.y0 + d.y1) / 2));
    expect(end.x === d.x1 || end.x === d.x0).toBe(true);
    expect(back[1].y).toBeGreaterThan(back[0].y); // down out of the body first
  });

  it("enters its loop's node from the side and crosses no other edge, in every loop of the corpus", async () => {
    for (const name of ["00-owner-a", "06-repeat", "07-repeat-backward", "08-repeat-break", "09-while", "10-while-nested-if", "19-nested", "21-loop-in-partition"]) {
      const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
      const ir = await pumlToIr(SRC);
      const svg = await renderSvg(ir);
      const order = new Map(ir.nodes.map((n, i) => [n.id, i]));
      const all = ir.edges.filter((e) => e.kind === "flow").map((e) => ({ e, p: pts(edgePath(svg, e.from, e.to)) }));
      const backs = all.filter(({ e }) => order.get(e.to)! < order.get(e.from)!);
      expect(backs.length, name).toBeGreaterThan(0);
      for (const back of backs) {
        const [a, b] = back.p.slice(-2);
        expect(a.y, `${name}: ${back.e.from}>${back.e.to} in from the side`).toBe(b.y);
        for (const other of all)
          if (other !== back) expect(routesCross(back.p, other.p), `${name}: ${back.e.from}>${back.e.to} x ${other.e.from}>${other.e.to}`).toBe(false);
      }
    }
  });

  it("lets a loop's exits leave down the left of the loop, crossing no other edge, in every loop of the corpus", async () => {
    const left = new Set(["08-repeat-break", "09-while", "10-while-nested-if", "00-owner-a", "21-loop-in-partition"]);
    for (const name of ["00-owner-a", "06-repeat", "07-repeat-backward", "08-repeat-break", "09-while", "10-while-nested-if", "19-nested", "21-loop-in-partition"]) {
      const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
      const ir = await pumlToIr(SRC);
      const svg = await renderSvg(ir);
      const all = ir.edges.map((e, i) => ({ i, e, p: pts(edgePath(svg, e.from, e.to)) })).filter(({ e }) => e.kind === "flow");
      const exits = loopExits(ir).flatMap((l) => l.exits);
      const broke = breaks(ir);
      for (const i of exits) {
        const exit = all.find((a) => a.i === i)!;
        // a break drops from its decision's bottom vertex first, then goes left (PUML-162)
        const turn = broke.has(i) ? 2 : 1;
        if (broke.has(i)) expect(exit.p[1].x, `${name}: ${exit.e.from}>${exit.e.to} drops first`).toBe(exit.p[0].x);
        if (left.has(name)) expect(exit.p[turn].x, `${name}: ${exit.e.from}>${exit.e.to} leaves to the left`).toBeLessThan(exit.p[0].x);
        for (const other of all)
          if (other !== exit) expect(routesCross(exit.p, other.p), `${name}: ${exit.e.from}>${exit.e.to} x ${other.e.from}>${other.e.to}`).toBe(false);
      }
    }
  });

  it("puts what follows a while below its loop, not beside its body", async () => {
    const ir = await pumlToIr("@startuml\nstart\nwhile (¿Quedan comentarios?) is (sí)\n  :Reescribir comentario;\nendwhile (no)\n:Informar;\nstop\n@enduml\n");
    const svg = await renderSvg(ir);
    expect(tops(svg).get("action-2")!).toBeGreaterThan(tops(svg).get("action-1")! + 34);
  });

  it("never leaves the merge of an if inside a while from its top corner, where the branches enter", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "10-while-nested-if.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    const merge = ir.nodes.find((n) => n.classifier === "merge")!.id;
    const loop = ir.nodes.find((n) => n.kind === "decision" && n.label.includes("tareas"))!.id;
    const back = pts(edgePath(svg, merge, loop));
    const m = box(svg, merge);
    expect(back[0].y).toBe(Math.round((m.y0 + m.y1) / 2));
    expect(back[1].y).toBe(back[0].y); // out sideways from a corner
  });
});

describe("activity split, arrow colour and branch labels (PUML-133)", () => {
  const corpus = (name: string) => readFileSync(join(import.meta.dirname, "..", "corpus", "activity", name), "utf8");

  it("draws a split as two thin lines in the edge colour, the branches leaving one and meeting at the other", async () => {
    const ir = await pumlToIr(corpus("13-split.puml"));
    const svg = await renderSvg(ir);
    const lines = [...svg.matchAll(/class="pr-bar pr-classifier-split"><rect x="[\d.-]+" y="[\d.-]+" width="[\d.]+" height="([\d.]+)"/g)];
    expect(lines.map((m) => Number(m[1]))).toEqual([2, 2]);
    expect(flows(ir)).toEqual(expect.arrayContaining(["split-1>action-1", "split-1>action-2", "action-1>split-2", "action-2>split-2"]));
  });

  it("draws an arrow and its arrowhead in the colour the arrow names, the others in the theme's", async () => {
    const ir = await pumlToIr(corpus("20-arrow-labels.puml"));
    const svg = await renderSvg(ir);
    const red = [...svg.matchAll(/<path class="pr-edge pr-edge-flow" d="[^"]*" marker-end="url\(#[^)]*-c-red\)" style="stroke:red"\/>/g)];
    expect(red).toHaveLength(1);
    expect(svg).toMatch(/<marker id="[^"]*-c-red"[^>]*>[^<]*<path[^>]*style="stroke:red;/);
    expect([...svg.matchAll(/class="pr-edge pr-edge-flow"/g)].length).toBeGreaterThan(1);
  });

  it("puts a branch's label where it leaves its decision, nearer the diamond than the node it leads to", async () => {
    const ir = await pumlToIr(corpus("01-if-else.puml"));
    const svg = await renderSvg(ir);
    const decision = ir.nodes.find((n) => n.kind === "decision" && n.classifier !== "merge")!;
    // the diamond's lowest point, where its branches leave it
    const d = svg.match(new RegExp(`data-id="${decision.id}" class="pr-decision[^"]*"><path d="([^"]*)"`))![1];
    const dy = Math.max(...[...d.matchAll(/-?[\d.]+,(-?[\d.]+)/g)].map((m) => Number(m[1])));
    for (const edge of ir.edges.filter((e) => e.from === decision.id)) {
      const ly = Number(svg.match(new RegExp(`<text class="pr-edge-label" x="-?[\\d.]+" y="(-?[\\d.]+)">${edge.label}<`))![1]);
      const ty = tops(svg).get(edge.to)!;
      expect(Math.abs(ly - dy), edge.label).toBeLessThan(Math.abs(ty - ly));
    }
  });
});

describe("follow-ups of !76 and !79 (PUML-142)", () => {
  it("puts a straight arrow's label on its right, just beside the line", async () => {
    const ir = await pumlToIr(readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "20-arrow-labels.puml"), "utf8"));
    const svg = await renderSvg(ir);
    for (const edge of ir.edges.filter((e) => e.label)) {
      const line = new RegExp(`data-from="${edge.from}" data-to="${edge.to}"[^>]*>(?:<title>[^<]*</title>)?<path class="pr-edge-hit" d="M(-?[\\d.]+),`).exec(svg)!;
      const lx = Number(new RegExp(`<text class="pr-edge-label" x="(-?[\\d.]+)" y="-?[\\d.]+">${edge.label}<`).exec(svg)![1]);
      expect(lx - Number(line[1]), edge.label).toBeGreaterThan(0);
      expect(lx - Number(line[1]), edge.label).toBeLessThan(20);
    }
  });
});

describe("a loop inside a partition (PUML-138)", () => {
  it("is laid out top down, as at the top level", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "21-loop-in-partition.puml"), "utf8");
    const { placed } = await layout(await pumlToIr(SRC));
    const top = (label: string) => placed.find((p) => p.node.label === label)!.y;
    const down = ["Leer", "¿Quedan comentarios?", "Responder", "Probar", "¿Falla?", "Publicar"].map(top);
    for (let i = 1; i < down.length; i++) expect(down[i], `step ${i}`).toBeGreaterThan(down[i - 1]);
  });
});

describe("a partition laid out as a drawing of its own (PUML-139)", () => {
  const edgePath = (svg: string, from: string, to: string) =>
    new RegExp(`data-from="${from}" data-to="${to}"[^>]*>(?:<title>[^<]*</title>)?<path class="pr-edge-hit" d="([^"]*)"`).exec(svg)?.[1] ?? "";
  const pts = (d: string) => [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  it("draws an elseif chain inside a partition on one row, left to right, crossing no other edge", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "22-elseif-in-partition.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    const chain = ir.nodes.filter((n) => n.kind === "decision" && n.classifier !== "merge").map((n) => n.id);
    expect(chain).toHaveLength(3);
    const box = (id: string) => {
      const m = svg.match(new RegExp(`data-id="${id}" class="pr-decision[^"]*"><path d="M(-?[\\d.]+),(-?[\\d.]+)`));
      expect(m, id).not.toBeNull();
      return { x: Number(m![1]), y: Number(m![2]) };
    };
    const row = chain.map(box);
    expect(new Set(row.map((p) => p.y)).size).toBe(1);
    expect(row[0].x).toBeLessThan(row[1].x);
    expect(row[1].x).toBeLessThan(row[2].x);
    const all = ir.edges.filter((e) => e.kind === "flow").map((e) => ({ e, p: pts(edgePath(svg, e.from, e.to)) }));
    for (const a of all)
      for (const b of all)
        if (a !== b && a.e.from !== b.e.from && a.e.to !== b.e.to)
          expect(routesCross(a.p, b.p), `${a.e.from}>${a.e.to} x ${b.e.from}>${b.e.to}`).toBe(false);
  });

  it("takes a break out of the middle of a partition by its side, through no node and across no other edge (PUML-147)", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "23-break-in-partition.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed } = await flowLayout(ir);
    const svg = await renderSvg(ir);
    const roto = ir.nodes.find((n) => n.label === "¿Roto?")!;
    const inside = new Set(ir.nodes.filter((n) => n.parent).map((n) => n.id));
    const brk = ir.edges.find((e) => e.from === roto.id && !inside.has(e.to))!;
    const p = pts(edgePath(svg, brk.from, brk.to));
    const d = placed.find((q) => q.node.id === roto.id)!;
    // from the diamond's bottom vertex, a short drop, then left, as PlantUML draws a break (PUML-162)
    expect(p[0], "leaves from the diamond's bottom vertex").toEqual({ x: Math.round(d.x + d.w / 2), y: d.y + d.h });
    expect(p[1].x).toBe(p[0].x);
    expect(p[2].x).toBeLessThan(p[0].x);
    const leaves = placed.filter((q) => q.node.kind !== "container" && q.node.id !== brk.from && q.node.id !== brk.to);
    for (let i = 1; i < p.length; i++) expect(segmentCrosses(leaves, p[i - 1].x, p[i - 1].y, p[i].x, p[i].y, []), `segment ${i}`).toBe(false);
    // another way into the same merge meets the break on the merge's bar (PUML-140), which both run along: compare
    // the two only up to where each reaches the bar (since PUML-153 the while's 'no' comes down the left too)
    const bar = p[p.length - 1].y;
    const toBar = (r: { x: number; y: number }[]) => r.slice(0, r.findIndex((q) => q.y === bar) + 1);
    for (const e of ir.edges.filter((x) => x !== brk && x.kind === "flow")) {
      const o = pts(edgePath(svg, e.from, e.to));
      expect(e.to === brk.to ? routesCross(toBar(p), toBar(o)) : routesCross(p, o), `${e.from}>${e.to}`).toBe(false);
    }
  });

  it("joins an edge that crosses a partition's border to the node inside, straight down", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "14-partition.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const svg = await renderSvg(ir);
    const inside = new Set(ir.nodes.filter((n) => n.parent).map((n) => n.id));
    const crossing = ir.edges.filter((e) => e.kind === "flow" && inside.has(e.from) !== inside.has(e.to));
    expect(crossing.length).toBeGreaterThan(0);
    for (const e of crossing) {
      const p = pts(edgePath(svg, e.from, e.to));
      const [a, b] = inside.has(e.to) ? p.slice(-2) : p.slice(0, 2);
      expect(a.x, `${e.from}>${e.to}`).toBe(b.x);
    }
  });
});

describe("an if's or a switch's branches (PUML-148)", () => {
  it("leave the diamond's left and right corners, a switch's middle one its bottom, crossing nothing", async () => {
    for (const name of ["01-if-else", "04-if-stop-branch", "05-switch", "17-detach-kill"]) {
      const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
      const ir = await pumlToIr(SRC);
      const { placed, routes } = await flowLayout(ir);
      const at = (id: string) => placed.find((q) => q.node.id === id)!;
      const d = ir.nodes.find((n) => n.kind === "decision" && n.classifier !== "merge")!;
      const p = at(d.id);
      const branches = ir.edges.flatMap((e, i) => (e.from === d.id ? [i] : []));
      const starts = branches.map((i) => routes.get(i)!.points[0]);
      expect(starts[0], `${name}: first branch from the left corner`).toEqual({ x: p.x, y: p.y + p.h / 2 });
      expect(starts.at(-1), `${name}: last branch from the right corner`).toEqual({ x: p.x + p.w, y: p.y + p.h / 2 });
      for (const s of starts.slice(1, -1)) expect(s, `${name}: a middle branch from the bottom`).toEqual({ x: p.x + p.w / 2, y: p.y + p.h });
      const leaves = placed.filter((q) => q.node.kind !== "container");
      for (const i of branches) {
        const r = routes.get(i)!.points;
        const e = ir.edges[i];
        for (let k = 1; k < r.length; k++)
          expect(segmentCrosses(leaves, r[k - 1].x, r[k - 1].y, r[k].x, r[k].y, [at(e.from), at(e.to)]), `${name}: ${e.from}>${e.to}`).toBe(false);
        for (const [j, o] of routes) if (j !== i) expect(routesCross(r, o.points), `${name}: ${e.from}>${e.to} x ${j}`).toBe(false);
      }
      const labels = branches.map((i) => routes.get(i)!.label).filter((l): l is NonNullable<typeof l> => !!l);
      for (const a of labels)
        for (const b of labels)
          if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y <= b.y - b.h || b.y <= a.y - a.h, `${name}: labels apart`).toBe(true);
    }
  });
});

describe("an if with no else (PUML-148, w2:pC and code-f3 on !90)", () => {
  it("keeps the branch with actions below the decision and takes the empty one out of the right corner", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "03-if-no-else.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    const d = ir.nodes.find((n) => n.kind === "decision" && n.classifier !== "merge")!;
    const p = at(d.id);
    const merge = ir.nodes.find((n) => n.classifier === "merge")!;
    const [full, empty] = ir.edges.flatMap((e, i) => (e.from === d.id ? [i] : [])).sort((a, b) => Number(ir.edges[a].to === merge.id) - Number(ir.edges[b].to === merge.id));
    expect(routes.get(full)!.points[0]).toEqual({ x: p.x + p.w / 2, y: p.y + p.h });
    expect(routes.get(empty)!.points[0]).toEqual({ x: p.x + p.w, y: p.y + p.h / 2 });
    const guardar = at(ir.edges[full].to);
    expect(Math.abs(guardar.x + guardar.w / 2 - (p.x + p.w / 2)), "Guardar on the decision's axis").toBeLessThanOrEqual(2);
  });
});

describe("the merge and what follows on the decision's axis (PUML-149)", () => {
  it("centres an if's merge, or what follows a while, under its decision, crossing nothing", async () => {
    const cases: [string, (ir: RenderIr) => [string, string]][] = [
      ["01-if-else", (ir) => [ir.nodes.find((n) => n.kind === "decision" && n.classifier !== "merge")!.id, ir.nodes.find((n) => n.classifier === "merge")!.id]],
      ["03-if-no-else", (ir) => [ir.nodes.find((n) => n.kind === "decision" && n.classifier !== "merge")!.id, ir.nodes.find((n) => n.classifier === "merge")!.id]],
      ["09-while", (ir) => [ir.nodes.find((n) => n.kind === "decision")!.id, ir.nodes.find((n) => n.label === "Informar")!.id]],
      ["10-while-nested-if", (ir) => [ir.nodes.find((n) => n.kind === "decision")!.id, ir.nodes.find((n) => n.label === "Cerrar")!.id]],
    ];
    for (const [name, pick] of cases) {
      const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
      const ir = await pumlToIr(SRC);
      const { placed, routes } = await flowLayout(ir);
      const at = (id: string) => placed.find((q) => q.node.id === id)!;
      const [d, n] = pick(ir).map(at);
      expect(Math.abs(n.x + n.w / 2 - (d.x + d.w / 2)), `${name}: ${n.node.label || "merge"} under ${d.node.label}`).toBeLessThanOrEqual(2);
      const leaves = placed.filter((q) => q.node.kind !== "container");
      for (const [i, r] of routes) {
        const e = ir.edges[i];
        const ends = [at(e.from), at(e.to)].filter(Boolean);
        for (let k = 1; k < r.points.length; k++)
          expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, ends), `${name}: ${e.from}>${e.to} through a node`).toBe(false);
      }
    }
  });
});

describe("a fork's or a split's bars (PUML-150)", () => {
  it("span every branch, each branch one straight piece at its node's centre, crossing nothing", async () => {
    for (const name of ["11-fork", "13-split"]) {
      const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
      const ir = await pumlToIr(SRC);
      const { placed, routes } = await flowLayout(ir);
      const at = (id: string) => placed.find((q) => q.node.id === id)!;
      const leaves = placed.filter((q) => q.node.kind !== "container");
      for (const bar of placed.filter((q) => q.node.kind === "bar")) {
        const outs = ir.edges.flatMap((e, i) => (e.from === bar.node.id ? [i] : []));
        const ins = ir.edges.flatMap((e, i) => (e.to === bar.node.id ? [i] : []));
        const [branches, end] = outs.length > 1 ? [outs, (i: number) => at(ir.edges[i].to)] : [ins, (i: number) => at(ir.edges[i].from)];
        for (const i of branches) {
          const n = end(i);
          const cx = n.x + n.w / 2;
          const pts = routes.get(i)!.points;
          expect(pts, `${name}: ${ir.edges[i].from}>${ir.edges[i].to} straight`).toHaveLength(2);
          expect(pts[0].x === cx && pts[1].x === cx, `${name}: at ${n.node.label}'s centre`).toBe(true);
          expect(bar.x <= cx && cx <= bar.x + bar.w, `${name}: the bar reaches ${n.node.label}`).toBe(true);
        }
      }
      for (const [i, r] of routes) {
        const e = ir.edges[i];
        for (let k = 1; k < r.points.length; k++)
          expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${name}: ${e.from}>${e.to}`).toBe(false);
        for (const [j, o] of routes) if (j !== i) expect(routesCross(r.points, o.points), `${name}: ${e.from}>${e.to} x ${j}`).toBe(false);
      }
    }
  });
});

describe("a join reached from a loop's decision (w2:p23 on !92)", () => {
  it("keeps the decision's exit out of its own side, not beside its other branch", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "19-nested.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    const more = ir.nodes.find((n) => n.label === "¿Más?")!;
    const p = at(more.id);
    const start = (label: string) => routes.get(ir.edges.findIndex((e) => e.from === more.id && e.label === label))!.points[0];
    const [yes, no] = [start("sí"), start("no")];
    // the exit to the join is not pulled to the diamond's middle, and the two labels don't run together (since
    // PUML-152 'no' leaves the left corner, the loop's exit side)
    expect(no.x, "'no' not pulled under the decision's centre").not.toBe(p.x + p.w / 2);
    const label = (l: string) => routes.get(ir.edges.findIndex((e) => e.from === more.id && e.label === l))!.label!;
    const [ly, ln] = [label("sí"), label("no")];
    expect(ly.x + ly.w <= ln.x || ln.x + ln.w <= ly.x || ly.y <= ln.y - ln.h || ln.y <= ly.y - ly.h, "'sí' and 'no' labels apart").toBe(true);
    void yes;
  });
});

describe("a while whose body is a partition (PUML-153)", () => {
  it("brings its way back into the decision's right corner and takes 'no' down the left, round the partition", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "23-break-in-partition.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    const d = ir.nodes.find((n) => n.label === "¿Quedan?")!;
    const p = at(d.id);
    const back = ir.edges.findIndex((e) => e.to === d.id && e.kind === "flow" && e.from !== ir.nodes.find((n) => n.kind === "start")!.id);
    const pts = routes.get(back)!.points;
    expect(pts.at(-1), "into the right corner").toEqual({ x: p.x + p.w, y: p.y + p.h / 2 });
    expect(pts.at(-2)!.y, "coming in level").toBe(p.y + p.h / 2);
    const no = routes.get(ir.edges.findIndex((e) => e.from === d.id && e.label === "no"))!.points;
    expect(no[0], "'no' from the left corner").toEqual({ x: p.x, y: p.y + p.h / 2 });
    const part = placed.find((q) => q.node.kind === "container")!;
    const boxes = [...placed.filter((q) => q.node.kind !== "container")];
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      const ends = [at(e.from), at(e.to)];
      for (let k = 1; k < r.points.length; k++) {
        const [a, b] = [r.points[k - 1], r.points[k]];
        expect(segmentCrosses(boxes, a.x, a.y, b.x, b.y, ends), `${e.from}>${e.to} through a node`).toBe(false);
      }
      // 'no', and the way back once it has left the partition by its port on the bottom border, run outside the
      // partition: no point of theirs inside it (w2:p23 and w2:pC on !93)
      if (i === back || e.label === "no") {
        const inside = (q: { x: number; y: number }) => q.x > part.x && q.x < part.x + part.w && q.y > part.y && q.y < part.y + part.h;
        const out = i === back ? r.points.slice(r.points.findIndex((q) => q.y === part.y + part.h)) : r.points;
        if (i === back) expect(out.length, "the way back leaves by the bottom border").toBeGreaterThan(1);
        for (const q of out) expect(inside(q), `${i === back ? "way back" : "'no'"} outside ${part.node.label}`).toBe(false);
      }
    }
  });
});

describe("a repeat's backward action (PUML-151)", () => {
  it("sits right of the loop between its top and its condition, on the way back, and what follows comes under the condition", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "07-repeat-backward.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const [top, valid, d, warn, save] = ["Pedir dato", "Validar", "¿Inválido?", "Avisar del error", "Guardar"].map(by);
    expect(warn.x, "right of the loop").toBeGreaterThanOrEqual(Math.max(top.x + top.w, valid.x + valid.w, d.x + d.w));
    expect(warn.y, "below the top").toBeGreaterThanOrEqual(top.y + top.h / 2);
    expect(warn.y + warn.h, "above the condition").toBeLessThanOrEqual(d.y + d.h / 2);
    const route = (from: (typeof placed)[number], to: (typeof placed)[number]) => routes.get(ir.edges.findIndex((e) => e.from === from.node.id && e.to === to.node.id))!.points;
    expect(route(d, warn)[0], "'sí' from the right corner").toEqual({ x: d.x + d.w, y: d.y + d.h / 2 });
    const back = route(warn, top);
    expect(back.at(-1), "into the top's right side").toEqual({ x: top.x + top.w, y: top.y + top.h / 2 });
    expect(back.at(-2)!.y, "coming in level").toBe(top.y + top.h / 2);
    expect(save.x + save.w / 2, "Guardar under the condition").toBe(d.x + d.w / 2);
    expect(route(d, save), "'no' straight down").toHaveLength(2);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      for (const [j, o] of routes) if (j !== i) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("a while beside another fork branch (PUML-152)", () => {
  it("keeps its way back on the right and its exit on the left, the other branch making room", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "19-nested.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    const more = placed.find((q) => q.node.label === "¿Más?")!;
    const into = ir.edges.flatMap((e, i) => (e.to === more.node.id && e.kind === "flow" ? [i] : []));
    const wayBack = into.map((i) => routes.get(i)!.points).find((p) => p.at(-1)!.y === more.y + more.h / 2)!;
    expect(wayBack, "¿Más?'s way back comes in level at a corner").toBeDefined();
    expect(wayBack.at(-1), "into its right corner").toEqual({ x: more.x + more.w, y: more.y + more.h / 2 });
    const no = routes.get(ir.edges.findIndex((e) => e.from === more.node.id && e.label === "no"))!.points;
    expect(no[0], "'no' from its left corner").toEqual({ x: more.x, y: more.y + more.h / 2 });
    const leaves = placed.filter((q) => q.node.kind !== "container");
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      for (const [j, o] of routes) if (j !== i) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("a loop's body on its axis (PUML-154)", () => {
  // each loop drawn as one column, as PlantUML does: the nodes listed share their centre
  const column = async (name: string, labels: string[]) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const cx = labels.map((label) => {
      const p = placed.find((q) => q.node.label === label)!;
      return p.x + p.w / 2;
    });
    for (const [k, x] of cx.entries()) expect(Math.abs(x - cx[0]), `${labels[k]} under ${labels[0]}`).toBeLessThanOrEqual(2);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      for (const [j, o] of routes) if (j !== i) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  };
  it("draws 06-repeat's loop as one column, with no crossings", () => column("06-repeat", ["Generar cuerpo", "Comparar", "¿Cambió?", "Publicar"]));
  it("draws 07-repeat-backward's loop as one column, with no crossings", () => column("07-repeat-backward", ["Pedir dato", "Validar", "¿Inválido?", "Guardar"]));
  it("draws 08-repeat-break's loop as one column, with no crossings", () => column("08-repeat-break", ["Leer línea", "¿Fin de fichero?", "Procesar línea", "¿Más?"]));
  it("draws 09-while's loop as one column, with no crossings", () => column("09-while", ["¿Quedan comentarios?", "Reescribir comentario", "Informar"]));
  // the merge after the while takes Probar under ¿Quedan comentarios?, and the repeat's condition follows (w2:p23, w2:pC)
  it("draws 21-loop-in-partition's two loops as one column, with no crossings", () =>
    column("21-loop-in-partition", ["Leer", "¿Quedan comentarios?", "Responder", "Probar", "¿Falla?"]));
});

describe("a route into a fork bar (PUML-156)", () => {
  const draw = async (name: string) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    return { ir, ...(await flowLayout(ir)) };
  };
  it("drops straight from a loop's condition onto the fork below it, crossing nothing", async () => {
    const { ir, placed, routes } = await draw("00-owner-a");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    const d = placed.find((q) => q.node.label === "¿Cambió?")!;
    const fork = placed.find((q) => q.node.kind === "bar")!;
    const into = routes.get(ir.edges.findIndex((e) => e.from === d.node.id && e.to === fork.node.id))!.points;
    expect(into, "one vertical piece at ¿Cambió?'s centre").toEqual([{ x: d.x + d.w / 2, y: d.y + d.h }, { x: d.x + d.w / 2, y: fork.y }]);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      for (const [j, o] of routes) if (j !== i) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
  it("keeps a fork bar within its branches when the route into it comes from beyond, the route keeping its jog", async () => {
    const { ir, placed, routes } = await draw("17-detach-kill");
    const fork = placed.find((q) => q.node.kind === "bar" && ir.edges.filter((e) => e.from === q.node.id).length > 1)!;
    const kids = ir.edges.filter((e) => e.from === fork.node.id).map((e) => placed.find((q) => q.node.id === e.to)!);
    const centres = kids.map((q) => q.x + q.w / 2);
    // BAR_PAD (12) past the outer branches' centres, as spanBars makes it
    expect(fork.x + fork.w, "the bar ends past its right branch by its pad, not under Seguir").toBeLessThanOrEqual(Math.max(...centres) + 12);
    const seguir = placed.find((q) => q.node.label === "Seguir")!;
    expect(routes.get(ir.edges.findIndex((e) => e.from === seguir.node.id && e.to === fork.node.id))!.points.length, "Seguir's way in jogs").toBeGreaterThan(2);
  });
});

describe("an elseif row's branches (PUML-157)", () => {
  const row = async (name: string) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const route = (from: string, label: string) => routes.get(ir.edges.findIndex((e) => e.from === by(from).node.id && e.label === label))!.points;
    for (const d of ["¿Rojo?", "¿Ámbar?", "¿Verde?"].map(by)) {
      const cx = d.x + d.w / 2;
      const yes = route(d.node.label!, "sí");
      expect(yes, `${d.node.label} 'sí' straight down from its bottom vertex`).toEqual([{ x: cx, y: d.y + d.h }, { x: cx, y: yes[1].y }]);
    }
    const green = by("¿Verde?");
    const no = route("¿Verde?", "no");
    expect(no[0], "'no' from ¿Verde?'s right corner").toEqual({ x: green.x + green.w, y: green.y + green.h / 2 });
    expect(no[1].y, "level").toBe(no[0].y);
    expect(no.at(-1)!.x, "then down").toBe(no.at(-2)!.x);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  };
  it("drops each 'sí' straight and takes the else out of the last decision's right corner, crossing nothing", () => row("02-if-elseif-else"));
  it("does the same inside a partition", () => row("22-elseif-in-partition"));
});

describe("an if inside a loop's body (PUML-158)", () => {
  it("comes onto the loop's column as one block, its branches keeping their corners, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "10-while-nested-if.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const top = by("¿Hay tareas?");
    const blocked = by("¿Bloqueada?");
    const merge = placed.find((q) => q.node.kind === "decision" && q.node.classifier === "merge")!;
    for (const p of [by("Tomar tarea"), blocked, merge]) expect(Math.abs(centre(p) - centre(top)), `${p.node.label || "merge"} on the column`).toBeLessThanOrEqual(2);
    const route = (from: (typeof placed)[number], to: string) => routes.get(ir.edges.findIndex((e) => e.from === from.node.id && e.to === by(to).node.id))!.points;
    expect(route(blocked, "Aparcar")[0], "'sí' from the left corner").toEqual({ x: blocked.x, y: blocked.y + blocked.h / 2 });
    expect(route(blocked, "Hacer")[0], "'no' from the right corner").toEqual({ x: blocked.x + blocked.w, y: blocked.y + blocked.h / 2 });
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("a while whose body is a partition (PUML-159)", () => {
  it("drops 'sí' straight onto the partition, its insides on the decision's column, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "23-break-in-partition.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const d = by("¿Quedan?");
    const yes = routes.get(ir.edges.findIndex((e) => e.from === d.node.id && e.label === "sí"))!.points;
    expect(yes.every((q) => q.x === centre(d)), "'sí' one vertical line under ¿Quedan?").toBe(true);
    for (const label of ["Leer", "¿Roto?", "Guardar"]) expect(Math.abs(centre(by(label)) - centre(d)), `${label} on the column`).toBeLessThanOrEqual(2);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("an elseif row's merge (PUML-160)", () => {
  const check = async (name: string) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const xs = ["Parar", "Esperar"].map((l) => centre(by(l)));
    const middle = (xs[0] + xs[1]) / 2;
    const merge = placed.find((q) => q.node.kind === "decision" && q.node.classifier === "merge")!;
    for (const p of [merge, by("Fin del cruce")]) expect(Math.abs(centre(p) - middle), `${p.node.label || "merge"} under the middle`).toBeLessThanOrEqual(2);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  };
  it("sits with Fin del cruce under the middle of the row's branches, crossing nothing (02)", () => check("02-if-elseif-else"));
  it("sits with Fin del cruce under the middle of the row's branches, crossing nothing, inside a partition (22)", () => check("22-elseif-in-partition"));
});

describe("an if moved onto its loop's column, room made for it (PUML-161)", () => {
  it("brings 19's ¿A? and its merge under ¿Más?, the other fork branch right of the loop's way back, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "19-nested.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const more = by("¿Más?");
    const a = by("¿A?");
    const merge = placed.find((q) => q.node.kind === "decision" && q.node.classifier === "merge" && ir.edges.some((e) => e.from === by("Hacer A").node.id && e.to === q.node.id))!;
    for (const p of [a, merge]) expect(Math.abs(centre(p) - centre(more)), `${p.node.label || "merge"} on ¿Más?'s column`).toBeLessThanOrEqual(2);
    const yes = routes.get(ir.edges.findIndex((e) => e.from === more.node.id && e.to === a.node.id))!.points;
    expect(yes.every((q) => q.x === centre(more)), "'sí' one vertical line").toBe(true);
    const back = routes.get(ir.edges.findIndex((e) => e.from === merge.node.id && e.to === more.node.id))!.points;
    const backX = Math.max(...back.map((q) => q.x));
    for (const label of ["Intentar", "¿Fallo?"]) expect(by(label).x, `${label} right of ¿Más?'s way back`).toBeGreaterThan(backX);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("a break's decision (PUML-162)", () => {
  const check = async (name: string, decision: string, other: string) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const by = (label: string) => placed.find((q) => q.node.label === label)!;
    const d = by(decision);
    const u = by(other);
    const brk = routes.get([...breaks(ir)][0])!.points;
    expect(brk[0], "the break from the bottom vertex").toEqual({ x: Math.round(d.x + d.w / 2), y: d.y + d.h });
    expect(brk[1].x, "a short drop").toBe(brk[0].x);
    const side = routes.get(ir.edges.findIndex((e) => e.from === d.node.id && e.to === u.node.id))!.points;
    expect(side[0], "the other branch from the right corner").toEqual({ x: d.x + d.w, y: Math.round(d.y + d.h / 2) });
    expect(side.at(-1), "into its node's top middle").toEqual({ x: Math.round(u.x + u.w / 2), y: u.y });
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  };
  it("takes the break out of the bottom vertex and the other branch out of the right corner, crossing nothing, in a repeat (08)", () => check("08-repeat-break", "¿Fin de fichero?", "Procesar línea"));
  it("takes the break out of the bottom vertex and the other branch out of the right corner, crossing nothing, in a while's partition (23)", () => check("23-break-in-partition", "¿Roto?", "Guardar"));
});

describe("a decision's way into a join, and a break's label (PUML-163)", () => {
  it("drops 19's ¿Fallo? 'no' from its bottom vertex straight into the join, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "19-nested.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const d = placed.find((q) => q.node.label === "¿Fallo?")!;
    const bar = placed.find((q) => q.node.kind === "bar" && ir.edges.some((e) => e.from === d.node.id && e.to === q.node.id))!;
    const no = routes.get(ir.edges.findIndex((e) => e.from === d.node.id && e.to === bar.node.id))!.points;
    expect(no, "one vertical line from the bottom vertex onto the bar").toEqual([{ x: Math.round(d.x + d.w / 2), y: d.y + d.h }, { x: Math.round(d.x + d.w / 2), y: bar.y }]);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
  it("keeps 23's break label clear of its decision's other branch", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "23-break-in-partition.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const d = placed.find((q) => q.node.label === "¿Roto?")!;
    const u = placed.find((q) => q.node.label === "Guardar")!;
    const label = routes.get([...breaks(ir)][0])!.label!;
    const side = routes.get(ir.edges.findIndex((e) => e.from === d.node.id && e.to === u.node.id))!.points;
    // the label's box runs from y - h to y (as the bounds take it); the level piece at least 6 px below it
    expect(side[2].y - label.y, "level piece below the label").toBeGreaterThanOrEqual(6);
  });
});

describe("an if's side-corner branch (PUML-164)", () => {
  const check = async (name: string, decision: string, node: string) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const d = placed.find((q) => q.node.label === decision)!;
    const u = placed.find((q) => q.node.label === node)!;
    const cy = Math.round(d.y + d.h / 2);
    const ux = Math.round(u.x + u.w / 2);
    const no = routes.get(ir.edges.findIndex((e) => e.from === d.node.id && e.to === u.node.id))!.points;
    expect(no, "level to the node's centre, then straight down").toEqual([{ x: d.x + d.w, y: cy }, { x: ux, y: cy }, { x: ux, y: u.y }]);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  };
  it("takes ¿Bloqueada?'s 'no' level to Hacer's centre, then straight down, crossing nothing (10)", () => check("10-while-nested-if", "¿Bloqueada?", "Hacer"));
  it("takes ¿A?'s 'no' level to Hacer B's centre, then straight down, crossing nothing (19)", () => check("19-nested", "¿A?", "Hacer B"));
});

describe("a bar's one way in or out (PUML-165)", () => {
  const check = async (name: string, start: boolean, end: boolean) => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", `${name}.puml`), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const bars = placed.filter((q) => q.node.kind === "bar");
    const one = (bar: (typeof placed)[number], from: boolean) => ir.edges.flatMap((e, i) => (e.kind === "flow" && (from ? e.from : e.to) === bar.node.id ? [i] : []));
    if (start) {
      const s = placed.find((q) => q.node.kind === "start")!;
      const fork = bars.find((b) => one(b, true).length > 1)!;
      expect(Math.abs(centre(s) - centre(fork)), "the start over the fork's centre").toBeLessThanOrEqual(1);
      const way = routes.get(one(fork, false)[0])!.points;
      expect(way.every((q) => Math.abs(q.x - centre(fork)) <= 1), "the way in one vertical piece at the centre").toBe(true);
    }
    if (end) {
      const join = bars.find((b) => one(b, false).length > 1)!;
      const way = routes.get(one(join, true)[0])!.points;
      expect(way.every((q) => Math.abs(q.x - centre(join)) <= 1), "the way out one vertical piece at the centre").toBe(true);
    }
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  };
  it("puts 19's start over the fork bar's centre and its end under the join bar's, crossing nothing", () => check("19-nested", true, true));
  it("puts 12's start over the fork bar's centre, crossing nothing", () => check("12-fork-end-merge", true, false));
  it("puts 13's start over the split's centre and Procesar under the join's, crossing nothing", () => check("13-split", true, true));
});

describe("a fork's end merge under the middle of its branches (PUML-166)", () => {
  it("puts 12's end merge, Seguir and the end under the middle of Ruta A and Ruta B, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "12-fork-end-merge.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const byLabel = (l: string) => placed.find((q) => q.node.label === l)!;
    const mid = (centre(byLabel("Ruta A")) + centre(byLabel("Ruta B"))) / 2;
    const merge = placed.find((q) => q.node.classifier === "merge")!;
    const end = placed.find((q) => q.node.kind === "end")!;
    for (const [name, p] of [["merge", merge], ["Seguir", byLabel("Seguir")], ["end", end]] as const)
      expect(Math.abs(centre(p) - mid), `${name} under the middle`).toBeLessThanOrEqual(2);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("a split's line ends at its outer branches (PUML-167)", () => {
  it("ends 13's split and join lines at Entrada web's and Entrada CLI's branches", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "13-split.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed } = await flowLayout(ir);
    const centre = (p: (typeof placed)[number]) => p.x + p.w / 2;
    const xs = ["Entrada web", "Entrada CLI"].map((l) => centre(placed.find((q) => q.node.label === l)!));
    const lines = placed.filter((q) => q.node.kind === "bar" && q.node.classifier === "split");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(Math.abs(line.x - Math.min(...xs)), "left end on the outer branch").toBeLessThanOrEqual(1);
      expect(Math.abs(line.x + line.w - Math.max(...xs)), "right end on the outer branch").toBeLessThanOrEqual(1);
    }
  });
});

describe("a fork's way in lands on the bar's centre (PUML-168)", () => {
  it("lands 17's way from Seguir on the fork bar's centre, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "17-detach-kill.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const bars = placed.filter((q) => q.node.kind === "bar");
    const flowsOf = (pick: (e: (typeof ir.edges)[number]) => string, id: string) => ir.edges.flatMap((e, i) => (e.kind === "flow" && pick(e) === id ? [i] : []));
    const fork = bars.find((b) => flowsOf((e) => e.from, b.node.id).length > 1 && flowsOf((e) => e.to, b.node.id).length === 1)!;
    const pts = routes.get(flowsOf((e) => e.to, fork.node.id)[0])!.points;
    const [p0, p1] = pts.slice(-2);
    const cx = fork.x + fork.w / 2;
    expect(Math.abs(p1.x - cx), "lands at the bar's centre").toBeLessThanOrEqual(1);
    expect(p0.x, "the last piece vertical").toBe(p1.x);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("a join as wide as its fork when a branch is detached (PUML-170)", () => {
  it("draws 17's join as wide as its fork, the end under its centre, crossing nothing", async () => {
    const SRC = readFileSync(join(import.meta.dirname, "..", "corpus", "activity", "17-detach-kill.puml"), "utf8");
    const ir = await pumlToIr(SRC);
    const { placed, routes } = await flowLayout(ir);
    const fork = placed.find((q) => q.node.kind === "bar" && q.node.classifier === "fork")!;
    const bar = placed.find((q) => q.node.kind === "bar" && q.node.classifier === "join")!;
    expect(Math.abs(bar.x - fork.x), "left end with the fork's").toBeLessThanOrEqual(1);
    expect(Math.abs(bar.x + bar.w - (fork.x + fork.w)), "right end with the fork's").toBeLessThanOrEqual(1);
    const end = placed.find((q) => q.node.kind === "end")!;
    expect(Math.abs(end.x + end.w / 2 - (bar.x + bar.w / 2)), "the end under the join's centre").toBeLessThanOrEqual(1);
    const leaves = placed.filter((q) => q.node.kind !== "container");
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    for (const [i, r] of routes) {
      const e = ir.edges[i];
      for (let k = 1; k < r.points.length; k++)
        expect(segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, r.points[k].x, r.points[k].y, [at(e.from), at(e.to)]), `${e.from}>${e.to}`).toBe(false);
      // (the ways into one merge share its bar by design)
      for (const [j, o] of routes) if (j !== i && ir.edges[j].to !== e.to) expect(routesCross(r.points, o.points), `${e.from}>${e.to} x ${j}`).toBe(false);
    }
  });
});

describe("activity multiline action (PUML-172)", () => {
  const written = (body: string) => `@startuml\nstart\n${body}\n:after;\nstop\n@enduml\n`;
  const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);

  it("draws an action written over several lines as the one action the escaped-newline form draws", async () => {
    const spanned = await pumlToIr(written(":first line\nsecond line;"));
    const escaped = await pumlToIr(written(":first line\\nsecond line;"));
    expect(kinds(spanned)).toEqual(["start", "action", "action", "end"]);
    expect(kinds(spanned)).toEqual(kinds(escaped));
    expect(flows(spanned)).toEqual(flows(escaped));
    // the grammar's multiline token ends with its closing line's newline: no empty last line
    expect(spanned.nodes.find((n) => n.id === "action-1")!.label).toBe("first line\nsecond line");
    const drawn = texts(await renderSvg(spanned));
    expect(drawn).toEqual(["first line", "second line", "after"]);
    expect(drawn).toEqual(texts(await renderSvg(escaped)));
  });
});
