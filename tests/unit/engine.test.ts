// @covers render.engine.absolutePositions, render.engine.acrossRoute, render.engine.colorKey, render.engine.colouredMarkers, render.engine.adaptContainers, render.engine.anchor, render.engine.applyDeltas
// @covers render.engine.arrowScale, render.engine.bundleParallel, render.engine.classifierOf, render.engine.danglingNotice
// @covers render.engine.emit, render.engine.emitEdge, render.engine.emitNode, render.engine.headerText
// @covers render.engine.labelBox, render.engine.layout, render.engine.layoutLanes, render.engine.markers
// @covers render.engine.nodeSize, render.engine.noteLines, render.engine.renderSvg, render.engine.sideOf
// @covers render.engine.toElk, render.engine.unportedNotice, render.engine.joinAtMerges, render.engine.loopBackRoutes, render.engine.segmentCrosses, render.engine.routesCross, render.engine.loopNodes, render.engine.loopExits, render.engine.exitHints
// @covers render.engine.exitRoutes, render.engine.loopRoutes, render.engine.wayBack, render.engine.flowLayout, render.engine.borderPiece, render.engine.branchCorners, render.engine.onAxis, render.engine.rowAxis, render.engine.spanBars, render.engine.solid, render.engine.portOf, render.engine.backwardBeside, render.engine.openGutter, render.engine.breaks, render.engine.breakSide, render.engine.cornerLevel, render.engine.barAxis, render.engine.forkMerge, render.engine.mergeToMiddle, render.engine.barLanding, render.engine.widenToFork
import { describe, expect, it } from "vitest";

import {
  absolutePositions,
  acrossRoute,
  colorKey,
  colouredMarkers,
  adaptContainers,
  anchor,
  applyDeltas,
  arrowScale,
  bundleParallel,
  classifierOf,
  danglingNotice,
  emit,
  emitEdge,
  emitNode,
  headerText,
  JOIN_GAP,
  joinAtMerges,
  BACK_GAP,
  loopBackRoutes,
  segmentCrosses,
  routesCross,
  loopNodes,
  loopExits,
  exitHints,
  wayBack,
  flowLayout,
  borderPiece,
  branchCorners,
  onAxis,
  barAxis,
  barLanding,
  widenToFork,
  forkMerge,
  mergeToMiddle,
  cornerLevel,
  openGutter,
  breaks,
  breakSide,
  rowAxis,
  spanBars,
  solid,
  portOf,
  backwardBeside,
  exitRoutes,
  loopRoutes,
  labelBox,
  layout,
  layoutLanes,
  markers,
  nodeSize,
  noteLines,
  renderSvg,
  sideOf,
  toElk,
  unportedNotice,
} from "../../src/render/engine.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
import { IrValidationError, type IrEdge, type IrNode, type RenderIr } from "../../src/render/ir.js";

const PACK = "\u0000pack";
const LABEL_OF = "\u0000label";

const box = (id: string, extra: Partial<IrNode> = {}): IrNode => ({ id, kind: "box", label: id, ...extra });
const container = (id: string, extra: Partial<IrNode> = {}): IrNode => ({ id, kind: "container", label: id, ...extra });
const port = (id: string, parent: string, extra: Partial<IrNode> = {}): IrNode => ({
  id,
  kind: "port",
  label: id.split(".").pop()!,
  parent,
  ...extra,
});
const edge = (from: string, to: string, extra: Partial<IrEdge> = {}): IrEdge => ({
  from,
  to,
  kind: "association",
  ...extra,
});
const doc = (nodes: IrNode[], edges: IrEdge[] = [], extra: Partial<RenderIr> = {}): RenderIr => ({
  ir: 1,
  nodes,
  edges,
  ...extra,
});
const at = (node: IrNode, x = 0, y = 0, w = 100, h = 50, label?: { x: number; y: number; w: number; h: number }) => ({
  node,
  x,
  y,
  w,
  h,
  label,
});
const ids = (nodes: { id: string }[] | undefined) => (nodes ?? []).map((n) => n.id);

describe("labelBox", () => {
  it("sizes one line from its length", () => {
    expect(labelBox("abc")).toEqual({ text: "abc", width: 3 * 7 + 8, height: 14 });
  });

  it("takes the widest line and one row per line", () => {
    expect(labelBox("a\nabcd\nab")).toEqual({ text: "a\nabcd\nab", width: 4 * 7 + 8, height: 3 * 14 });
  });

  it("keeps a row for the empty string", () => {
    expect(labelBox("")).toEqual({ text: "", width: 8, height: 14 });
  });
});

describe("bundleParallel", () => {
  it("returns the same document when no relations are parallel", () => {
    const ir = doc([box("a"), box("b")], [edge("a", "b"), edge("b", "a")]);
    expect(bundleParallel(ir)).toBe(ir);
  });

  it("collapses parallels into the first one's slot, one text line each", () => {
    const ir = doc(
      [box("a"), box("b"), box("c")],
      [
        edge("a", "b", { label: "one", title: "why one" }),
        edge("b", "c"),
        edge("a", "b", { label: "two" }),
        edge("a", "b", { title: "why three" }),
      ],
    );
    const { edges } = bundleParallel(ir);
    expect(edges).toHaveLength(2);
    expect(edges[0]).toMatchObject({ from: "a", to: "b", label: "one\ntwo", title: "why one\nwhy three" });
    expect(edges[1]).toBe(ir.edges[1]);
  });

  it("leaves label and title absent when no parallel has one", () => {
    const { edges } = bundleParallel(doc([box("a"), box("b")], [edge("a", "b"), edge("a", "b")]));
    expect(edges).toHaveLength(1);
    expect(edges[0].label).toBeUndefined();
    expect(edges[0].title).toBeUndefined();
  });

  it.each([
    ["kind", { kind: "dependency" as const }],
    ["dash", { dashed: true }],
    ["link", { href: "x.html" }],
  ])("keeps relations apart when their %s differs", (_what, extra) => {
    const ir = doc([box("a"), box("b")], [edge("a", "b"), edge("a", "b", extra)]);
    expect(bundleParallel(ir).edges).toHaveLength(2);
  });

  it("treats a missing dash as an undashed relation", () => {
    const ir = doc([box("a"), box("b")], [edge("a", "b"), edge("a", "b", { dashed: false })]);
    expect(bundleParallel(ir).edges).toHaveLength(1);
  });

  it("never collapses sequence messages, which own their row", () => {
    const m1 = edge("a", "b", { kind: "message", order: 1 });
    const m2 = edge("a", "b", { kind: "message", order: 2 });
    const ir = doc([box("a"), box("b")], [m1, m2, edge("a", "b"), edge("a", "b")]);
    const { edges } = bundleParallel(ir);
    expect(edges).toHaveLength(3);
    expect(edges[0]).toBe(m1);
    expect(edges[1]).toBe(m2);
  });

  it("keeps references only when every parallel agrees on them", () => {
    const same = bundleParallel(
      doc([box("a"), box("b")], [edge("a", "b", { refs: { req: "R1" } }), edge("a", "b", { refs: { req: "R1" } })]),
    );
    expect(same.edges[0].refs).toEqual({ req: "R1" });
    const differ = bundleParallel(
      doc([box("a"), box("b")], [edge("a", "b", { refs: { req: "R1" } }), edge("a", "b", { refs: { req: "R2" } })]),
    );
    expect(differ.edges[0].refs).toBeUndefined();
  });

  it("does not mutate its input", () => {
    const ir = doc([box("a"), box("b")], [edge("a", "b", { label: "x" }), edge("a", "b", { label: "y" })]);
    bundleParallel(ir);
    expect(ir.edges).toHaveLength(2);
    expect(ir.edges[0].label).toBe("x");
  });
});

describe("applyDeltas", () => {
  it("adds a node's own delta and leaves the others alone", () => {
    const a = at(box("a"), 10, 20);
    const b = at(box("b"), 30, 40);
    applyDeltas(doc([a.node, b.node]), [a, b], { a: { dx: 5, dy: -7 } });
    expect([a.x, a.y]).toEqual([15, 13]);
    expect([b.x, b.y]).toEqual([30, 40]);
  });

  it("cascades every ancestor's delta down the subtree", () => {
    const outer = container("outer");
    const inner = container("inner", { parent: "outer" });
    const leaf = box("leaf", { parent: "inner" });
    const placed = [at(leaf, 0, 0), at(inner, 0, 0), at(outer, 0, 0)];
    applyDeltas(doc([outer, inner, leaf]), placed, {
      outer: { dx: 1, dy: 10 },
      inner: { dx: 2, dy: 20 },
      leaf: { dx: 4, dy: 40 },
    });
    expect(placed.map((p) => [p.x, p.y])).toEqual([
      [7, 70],
      [3, 30],
      [1, 10],
    ]);
  });

  it("does not resize anything", () => {
    const a = at(box("a"), 0, 0, 33, 44);
    applyDeltas(doc([a.node]), [a], { a: { dx: 5, dy: 5 } });
    expect([a.w, a.h]).toEqual([33, 44]);
  });
});

describe("adaptContainers", () => {
  it("wraps the children with padding and room for the label", () => {
    const c = at(container("c"), 999, 999, 1, 1);
    const kids = [at(box("a", { parent: "c" }), 100, 200, 50, 30), at(box("b", { parent: "c" }), 300, 250, 40, 20)];
    adaptContainers([...kids, c]);
    expect(c).toMatchObject({ x: 100 - 18, y: 200 - 18 - 22, w: 340 + 18 - (100 - 18), h: 270 + 18 - (200 - 18 - 22) });
  });

  it("never gets narrower than its own label", () => {
    const label = "a-very-long-container-label-here";
    const c = at(container("c", { label }), 0, 0, 1, 1);
    adaptContainers([at(box("a", { parent: "c" }), 100, 100, 10, 10), c]);
    expect(c.w).toBe(label.length * 8 + 16);
  });

  it("leaves an empty container and non-containers untouched", () => {
    const empty = at(container("c"), 1, 2, 3, 4);
    const lone = at(box("a", { parent: "c2" }), 5, 6, 7, 8);
    adaptContainers([empty, lone]);
    expect(empty).toMatchObject({ x: 1, y: 2, w: 3, h: 4 });
    expect(lone).toMatchObject({ x: 5, y: 6, w: 7, h: 8 });
  });

  it("folds bottom-up: an inner container grows before the outer one reads it", () => {
    const leaf = at(box("leaf", { parent: "inner" }), 500, 500, 10, 10);
    const inner = at(container("inner", { parent: "outer" }), 0, 0, 1, 1);
    const outer = at(container("outer"), 0, 0, 1, 1);
    adaptContainers([leaf, inner, outer]);
    expect(inner.x).toBe(482);
    expect(outer.x).toBe(inner.x - 18);
    expect(outer.y).toBe(inner.y - 18 - 22);
    expect(outer.x + outer.w).toBe(inner.x + inner.w + 18);
  });
});

describe("noteLines", () => {
  it("breaks on the PlantUML escape and on a real newline", () => {
    expect(noteLines(box("n", { label: "one\\ntwo\nthree" }))).toEqual(["one", "two", "three"]);
  });

  it("returns a single line when there is nothing to break", () => {
    expect(noteLines(box("n", { label: "only" }))).toEqual(["only"]);
    expect(noteLines(box("n", { label: "" }))).toEqual([""]);
  });
});

describe("headerText", () => {
  it("is the node's label, stereotype and sections left out", () => {
    expect(headerText(box("id", { label: "Shown", stereotype: "s", sections: [["x"]] }))).toBe("Shown");
  });
});

describe("nodeSize", () => {
  it("gives fixed sizes to the markers", () => {
    expect(nodeSize({ id: "p", kind: "port", label: "very-long-name" })).toEqual({ w: 11, h: 11 });
    expect(nodeSize({ id: "s", kind: "start", label: "" })).toEqual({ w: 20, h: 20 });
    expect(nodeSize({ id: "e", kind: "end", label: "" })).toEqual({ w: 24, h: 24 });
    expect(nodeSize({ id: "b", kind: "bar", label: "" })).toEqual({ w: 120, h: 6 });
  });

  it("sizes an action from its widest line and its line count", () => {
    expect(nodeSize({ id: "a", kind: "action", label: "ab\\nabcd" })).toEqual({
      w: 4 * 8 + 2 * 10 + 8,
      h: 2 * 18 + 2 * 10 - 4,
    });
  });

  it("sizes a decision from its label, or as a bare diamond", () => {
    expect(nodeSize({ id: "d", kind: "decision", label: "" })).toEqual({ w: 24, h: 24 });
    expect(nodeSize({ id: "d", kind: "decision", label: "ok?" })).toEqual({ w: 3 * 8 + 20 + 28, h: 18 + 22 });
  });

  it("leaves room for a note's fold", () => {
    expect(nodeSize({ id: "n", kind: "note", label: "abc\nde" })).toEqual({ w: 3 * 8 + 20 + 9, h: 20 + 2 * 18 });
  });

  it("reserves the badge on a box and not on a container", () => {
    expect(nodeSize(box("x", { label: "Foo" }))).toEqual({ w: 3 * 8 + 20 + 20, h: 20 + 18 });
    expect(nodeSize(container("x", { label: "Foo" }))).toEqual({ w: 3 * 8 + 20, h: 20 + 18 });
  });

  it("adds a header line for a stereotype, which can set the width", () => {
    expect(nodeSize(box("x", { label: "F", stereotype: "function" }))).toEqual({
      w: 8 * 8 + 16 + 20,
      h: 20 + 2 * 18,
    });
  });

  it("counts every compartment's gap and lines, and its widest member", () => {
    expect(nodeSize(box("x", { label: "F", sections: [["+abc: int", "-b"], []] }))).toEqual({
      w: 9 * 8 + 12 + 20,
      h: 20 + 18 + 2 * 4 + 2 * 18,
    });
  });
});

describe("toElk", () => {
  const rootChildren = (ir: RenderIr) => toElk(ir).root.children ?? [];

  it("keeps one connected piece on the root's layered layout", () => {
    const { root, edgeHome } = toElk(doc([box("a"), box("b")], [edge("a", "b")]));
    expect(ids(root.children)).toEqual(["a", "b"]);
    expect(root.edges).toHaveLength(1);
    expect(root.edges![0]).toMatchObject({ id: "e0", sources: ["a"], targets: ["b"] });
    expect(edgeHome.get(0)).toBe("root");
    expect(root.layoutOptions!["elk.direction"]).toBe("DOWN");
    expect(root.children![0]).toMatchObject({ width: nodeSize(box("a")).w, height: nodeSize(box("a")).h });
  });

  it("reverses hierarchy relations so a base sits above its subtypes", () => {
    const { root } = toElk(
      doc(
        [box("sub"), box("base"), box("impl")],
        [edge("sub", "base", { kind: "inheritance" }), edge("impl", "base", { kind: "realization" })],
      ),
    );
    expect(root.edges![0]).toMatchObject({ sources: ["base"], targets: ["sub"] });
    expect(root.edges![1]).toMatchObject({ sources: ["base"], targets: ["impl"] });
  });

  it("gives a labelled relation a label box and an unlabelled one none", () => {
    const { root } = toElk(doc([box("a"), box("b")], [edge("a", "b", { label: "uses" }), edge("b", "a")]));
    expect(root.edges![0].labels).toEqual([labelBox("uses")]);
    expect(root.edges![1].labels).toBeUndefined();
  });

  it("makes a container a compound node with padding for its header", () => {
    const [c] = rootChildren(doc([container("c"), box("a", { parent: "c" })]));
    expect(c.id).toBe("c");
    expect(ids(c.children)).toEqual(["a"]);
    expect(c.layoutOptions!["elk.padding"]).toBe("[top=40,left=18,bottom=18,right=18]");
  });

  it("merges a reopened container into one compound node", () => {
    const children = rootChildren(doc([container("c"), box("a", { parent: "c" }), container("c")]));
    expect(ids(children)).toEqual(["c"]);
  });

  it("treats a parent that is no container, or itself, as the root", () => {
    const children = rootChildren(doc([box("host"), box("a", { parent: "host" }), container("self", { parent: "self" })]));
    expect(ids(children).sort()).toEqual([`root${PACK}`]);
    expect(ids(children[0].children).sort()).toEqual(["a", "host", "self"]);
  });

  it("drops relations whose ends name nothing", () => {
    const { root, edgeHome } = toElk(doc([box("a")], [edge("a", "ghost"), edge("ghost", "a")]));
    expect(root.edges).toEqual([]);
    expect(edgeHome.size).toBe(0);
  });

  it("leaves a relation between a node and its own container to the emitter", () => {
    const { root, edgeHome } = toElk(doc([container("c"), box("a", { parent: "c" })], [edge("a", "c"), edge("c", "a")]));
    expect(root.edges).toEqual([]);
    expect(edgeHome.size).toBe(0);
  });

  it("declares a relation at the lowest level holding both ends", () => {
    const { root, edgeHome } = toElk(
      doc(
        [container("c"), box("x", { parent: "c" }), box("y", { parent: "c" }), box("z")],
        [edge("x", "y"), edge("x", "z")],
      ),
    );
    expect(edgeHome.get(0)).toBe("c");
    expect(edgeHome.get(1)).toBe("root");
    expect(root.edges!.map((e) => e.id)).toEqual(["e1"]);
    const c = root.children!.find((n) => n.id === "c")!;
    expect(c.edges!.map((e) => e.id)).toEqual(["e0"]);
  });

  it("packs several components and loose boxes into invisible nodes", () => {
    const { root, edgeHome } = toElk(
      doc([box("a"), box("b"), box("c"), box("d"), box("loose")], [edge("a", "b"), edge("c", "d")]),
    );
    expect(ids(root.children)).toEqual([`root${PACK}`]);
    const pack = root.children![0];
    expect(pack.layoutOptions!["elk.algorithm"]).toBe("rectpacking");
    expect(ids(pack.children)).toEqual([`root${PACK}0`, `root${PACK}1`, "loose"]);
    expect(ids(pack.children![0].children)).toEqual(["a", "b"]);
    expect(ids(pack.children![1].children)).toEqual(["c", "d"]);
    expect(pack.children![1].edges!.map((e) => e.id)).toEqual(["e1"]);
    expect(edgeHome.get(0)).toBe(`root${PACK}0`);
    expect(edgeHome.get(1)).toBe(`root${PACK}1`);
    expect(root.edges).toEqual([]);
  });

  it("does not pack a single node", () => {
    expect(ids(rootChildren(doc([box("a")])))).toEqual(["a"]);
  });

  it("keeps a child with an edge reaching above its level out of the pack", () => {
    const { root } = toElk(
      doc(
        [container("c"), box("x", { parent: "c" }), box("y", { parent: "c" }), box("z", { parent: "c" }), box("out")],
        [edge("x", "out")],
      ),
    );
    const c = root.children!.find((n) => n.id === "c")!;
    expect(ids(c.children)).toEqual(["x", `c${PACK}`]);
    expect(ids(c.children![1].children)).toEqual(["y", "z"]);
  });

  it("turns a port into an ELK port on its owner, never a child", () => {
    const { root } = toElk(
      doc([box("b"), port("b.i", "b", { direction: "in" }), port("b.o", "b", { direction: "out" }), port("b.n", "b", { side: "north" })]),
    );
    expect(ids(root.children)).toEqual(["b"]);
    const host = root.children![0];
    expect((host.ports ?? []).map((p) => [p.id, p.layoutOptions!["elk.port.side"]])).toEqual([
      ["b.i", "WEST"],
      ["b.o", "EAST"],
      ["b.n", "NORTH"],
    ]);
    expect(host.layoutOptions!["elk.portConstraints"]).toBe("FIXED_SIDE");
  });

  it("lays a port's name inside a container and leaves a box's to the emitter", () => {
    const { root } = toElk(doc([box("b"), port("b.p", "b"), container("c"), port("c.pp", "c")], [edge("b.p", "c.pp")]));
    const host = (id: string) => root.children!.find((n) => n.id === id)!;
    expect((host("b").ports![0] as { labels?: unknown }).labels).toBeUndefined();
    expect(host("b").layoutOptions!["elk.portLabels.placement"]).toBeUndefined();
    expect((host("c").ports![0] as { labels?: unknown }).labels).toEqual([{ text: "pp", width: 12, height: 10 }]);
    expect(host("c").layoutOptions!["elk.portLabels.placement"]).toBe("INSIDE");
  });

  it("grows a block to hold its busiest side", () => {
    const nodes = [box("b"), ...["p1", "p2", "p3", "p4"].map((p) => port(`b.${p}`, "b", { direction: "in" }))];
    const [host] = toElk(doc(nodes)).root.children!;
    expect(host.height).toBe(4 * 11 + 3 * 18 + 2 * 18);
    const across = [box("t"), ...["p1", "p2", "p3", "p4", "p5", "p6"].map((p) => port(`t.${p}`, "t", { side: "north" }))];
    const [top] = toElk(doc(across)).root.children!;
    expect(top.width).toBe(6 * 11 + 5 * 18 + 2 * 18);
    expect(top.height).toBe(nodeSize(box("t")).h);
  });

  it("gives a ports-only container the minimum its names need", () => {
    const [c] = toElk(
      doc([container("c"), port("c.left", "c", { direction: "in" }), port("c.rightmost", "c", { direction: "out" })]),
    ).root.children!;
    const width = 4 * 6 + 9 * 6 + 4 * 18 + 2 * 11;
    expect(c.layoutOptions!["elk.nodeSize.minimum"]).toBe(`(${width},${c.height})`);
  });

  it("wires a port by its own id and files the edge under the owner's level", () => {
    const { root, edgeHome } = toElk(
      doc([box("a"), port("a.o", "a", { direction: "out" }), box("b"), port("b.i", "b", { direction: "in" })], [edge("a.o", "b.i")]),
    );
    expect(root.edges![0]).toMatchObject({ sources: ["a.o"], targets: ["b.i"] });
    expect(edgeHome.get(0)).toBe("root");
  });

  it("reports a port's wire into its owner in the owner's coordinates", () => {
    const { root, edgeHome } = toElk(
      doc([container("c"), port("c.i", "c", { direction: "in" }), box("a", { parent: "c" })], [edge("c.i", "a")]),
    );
    expect(root.edges!.map((e) => e.id)).toEqual(["e0"]);
    expect(edgeHome.get(0)).toBe("c");
  });

  it("drops a port with no owner, and any relation through it", () => {
    const { root, edgeHome } = toElk(doc([box("a"), { id: "p", kind: "port", label: "p" }], [edge("p", "a")]));
    expect(ids(root.children)).toEqual(["a"]);
    expect(root.children![0].ports).toBeUndefined();
    expect(edgeHome.size).toBe(0);
  });

  it("reads left to right when most ports sit on the west and east borders", () => {
    const wide = toElk(doc([box("a"), port("a.i", "a", { direction: "in" }), port("a.o", "a", { direction: "out" })]));
    expect(wide.root.layoutOptions!["elk.direction"]).toBe("RIGHT");
    expect(wide.root.layoutOptions!["elk.layered.wrapping.strategy"]).toBe("SINGLE_EDGE");
    const tall = toElk(doc([box("a"), port("a.n", "a", { side: "north" }), port("a.s", "a", { side: "south" })]));
    expect(tall.root.layoutOptions!["elk.direction"]).toBe("DOWN");
    expect(tall.root.layoutOptions!["elk.layered.wrapping.strategy"]).toBeUndefined();
  });

  it("tightens the layers of a flow diagram only", () => {
    const key = "elk.layered.spacing.nodeNodeBetweenLayers";
    expect(toElk(doc([box("a"), box("b")], [edge("a", "b", { kind: "flow" })])).root.layoutOptions![key]).toBe("36");
    expect(toElk(doc([box("a"), box("b")], [edge("a", "b")])).root.layoutOptions![key]).toBe("56");
  });
});

describe("colorKey", () => {
  it("turns a colour into an id suffix of letters and digits only", () => {
    expect(colorKey("red")).toBe("-c-red");
    expect(colorKey("#FF0000")).toBe("-c-FF0000");
  });
});

describe("colouredMarkers", () => {
  const base = '<marker id="ptri-solid"><path class="pr-solid" d="M1,1"/></marker><marker id="parrow"><path class="pr-open" d="M1,1"/></marker>';
  it("repeats every marker once per colour, under its own id, painted in that colour", () => {
    const out = colouredMarkers(base, ["red", "red", "#00F"]);
    expect(out.match(/<marker /g)).toHaveLength(4);
    expect(out).toContain('<marker id="ptri-solid-c-red"><path class="pr-solid" style="stroke:red;fill:red"');
    expect(out).toContain('<marker id="parrow-c-00F"><path class="pr-open" style="stroke:#00F;"');
  });

  it("adds nothing when no edge has a colour", () => {
    expect(colouredMarkers(base, [])).toBe("");
  });
});

describe("acrossRoute", () => {
  const box = (id: string, x: number, y: number, w: number, h: number) => ({ node: { id, kind: "decision" as const, label: id }, x, y, w, h });
  it("runs straight from the right corner of one node to the left corner of the next when their middles are level", () => {
    const route = acrossRoute([box("a", 10, 50, 60, 40), box("b", 120, 50, 80, 40)], { from: "a", to: "b", kind: "flow" });
    expect(route?.points).toEqual([{ x: 70, y: 70 }, { x: 120, y: 70 }]);
    expect(route?.label).toBeUndefined();
  });

  it("steps at half way when the middles differ, and labels the step", () => {
    const route = acrossRoute([box("a", 10, 50, 60, 40), box("b", 120, 60, 80, 40)], { from: "a", to: "b", kind: "flow", label: "no" });
    expect(route?.points).toEqual([{ x: 70, y: 70 }, { x: 95, y: 70 }, { x: 95, y: 80 }, { x: 120, y: 80 }]);
    expect(route?.label).toMatchObject({ y: 66 });
  });

  it("runs straight at the target's middle when the middles differ only by rounding, with no one-pixel jog", () => {
    const route = acrossRoute([box("a", 10, 50, 60, 41), box("b", 120, 50, 80, 43)], { from: "a", to: "b", kind: "flow" });
    expect(route?.points).toEqual([{ x: 70, y: 72 }, { x: 120, y: 72 }]);
  });

  it("leaves an edge whose ends were not placed to the caller", () => {
    expect(acrossRoute([box("a", 0, 0, 10, 10)], { from: "a", to: "gone", kind: "flow" })).toBeUndefined();
  });
});

describe("absolutePositions", () => {
  it("offsets from the frame pad and accumulates through the nesting", () => {
    const out = absolutePositions({
      id: "root",
      children: [
        { id: "outer", x: 100, y: 200, width: 300, height: 400, children: [{ id: "inner", x: 1, y: 2, width: 3, height: 4 }] },
      ],
    });
    expect(out.get("outer")).toEqual({ x: 110, y: 210, w: 300, h: 400 });
    expect(out.get("inner")).toEqual({ x: 111, y: 212, w: 3, h: 4 });
    expect(out.has("root")).toBe(false);
  });

  it("rounds every field, without carrying the rounding down the tree", () => {
    const out = absolutePositions({
      id: "root",
      children: [
        { id: "a", x: 0.4, y: 0.4, width: 9.6, height: 9.4, children: [{ id: "b", x: 0.4, y: 0.4, width: 1, height: 1 }] },
      ],
    });
    expect(out.get("a")).toEqual({ x: 10, y: 10, w: 10, h: 9 });
    expect(out.get("b")).toEqual({ x: 11, y: 11, w: 1, h: 1 });
  });

  it("treats missing coordinates and sizes as zero", () => {
    expect(absolutePositions({ id: "root", children: [{ id: "a" }] }).get("a")).toEqual({ x: 10, y: 10, w: 0, h: 0 });
  });

  it("places ports relative to their owner and port names relative to the port", () => {
    const out = absolutePositions({
      id: "root",
      children: [
        {
          id: "a",
          x: 100,
          y: 100,
          width: 50,
          height: 50,
          ports: [
            { id: "a.p", x: 5, y: 6, width: 11, height: 11, labels: [{ x: 1, y: 2, width: 30, height: 10 }] } as never,
            { id: "a.q", x: 7, y: 8, width: 11, height: 11 },
          ],
        },
      ],
    });
    expect(out.get("a.p")).toEqual({ x: 115, y: 116, w: 11, h: 11 });
    expect(out.get(`a.p${LABEL_OF}`)).toEqual({ x: 116, y: 118, w: 30, h: 10 });
    expect(out.get("a.q")).toEqual({ x: 117, y: 118, w: 11, h: 11 });
    expect(out.has(`a.q${LABEL_OF}`)).toBe(false);
  });

  it("returns nothing for a childless root", () => {
    expect(absolutePositions({ id: "root" }).size).toBe(0);
  });
});

describe("layout", () => {
  it("places every node on integer coordinates, a base above its subtype", async () => {
    const { placed, routes } = await layout(
      doc([box("sub"), box("base")], [edge("sub", "base", { kind: "inheritance" })]),
    );
    const of = (id: string) => placed.find((p) => p.node.id === id)!;
    for (const p of placed) for (const v of [p.x, p.y, p.w, p.h]) expect(Number.isInteger(v)).toBe(true);
    expect(of("base").y + of("base").h).toBeLessThanOrEqual(of("sub").y);
    const { points } = routes.get(0)!;
    expect(points[0].y).toBe(of("sub").y);
    expect(points[points.length - 1].y).toBe(of("base").y + of("base").h);
  });

  it("keeps the declared direction for a relation that is no hierarchy", async () => {
    const { placed, routes } = await layout(doc([box("a"), box("b")], [edge("a", "b")]));
    const [a, b] = placed;
    expect(a.y + a.h).toBeLessThanOrEqual(b.y);
    const { points } = routes.get(0)!;
    expect(points[0].y).toBe(a.y + a.h);
    expect(points[points.length - 1].y).toBe(b.y);
  });

  it("lists children before containers, the deepest container first", async () => {
    const { placed } = await layout(
      doc([container("outer"), container("inner", { parent: "outer" }), box("leaf", { parent: "inner" })]),
    );
    expect(placed.map((p) => p.node.id)).toEqual(["leaf", "inner", "outer"]);
  });

  it("places a child inside its container, below the header", async () => {
    const { placed } = await layout(doc([container("c"), box("a", { parent: "c" })]));
    const [a, c] = placed;
    expect(a.x).toBeGreaterThanOrEqual(c.x + 18);
    expect(a.y).toBeGreaterThanOrEqual(c.y + 18 + 22);
    expect(a.x + a.w).toBeLessThanOrEqual(c.x + c.w);
    expect(a.y + a.h).toBeLessThanOrEqual(c.y + c.h);
  });

  it("places a reopened container once", async () => {
    const { placed } = await layout(doc([container("c"), box("a", { parent: "c" }), container("c")]));
    expect(placed.filter((p) => p.node.id === "c")).toHaveLength(1);
  });

  it("routes only what the router saw, under the edge's IR index", async () => {
    const { routes } = await layout(
      doc([box("a"), box("b"), container("c"), box("k", { parent: "c" })], [edge("a", "ghost"), edge("k", "c"), edge("a", "b")]),
    );
    expect([...routes.keys()]).toEqual([2]);
  });

  it("reports where the router put a relation's label", async () => {
    const { routes } = await layout(doc([box("a"), box("b")], [edge("a", "b", { label: "uses" })]));
    const { label } = routes.get(0)!;
    expect(label).toMatchObject({ w: labelBox("uses").width, h: labelBox("uses").height });
    expect(Number.isInteger(label!.x)).toBe(true);
    expect(Number.isInteger(label!.y)).toBe(true);
    expect(routes.get(0)!.points.length).toBeGreaterThanOrEqual(2);
  });

  it("shifts a packed component's route into absolute space", async () => {
    const { placed, routes } = await layout(
      doc([box("a"), box("b"), box("c"), box("d")], [edge("a", "b"), edge("c", "d")]),
    );
    for (const [i, [s, t]] of [["a", "b"], ["c", "d"]].entries()) {
      const from = placed.find((p) => p.node.id === s)!;
      const to = placed.find((p) => p.node.id === t)!;
      const { points } = routes.get(i)!;
      expect(points[0].y).toBe(from.y + from.h);
      expect(points[points.length - 1].y).toBe(to.y);
      expect(points[0].x).toBeGreaterThanOrEqual(from.x);
      expect(points[0].x).toBeLessThanOrEqual(from.x + from.w);
    }
  });

  it("gives a port a name box only when its name was laid out inside a container", async () => {
    const { placed } = await layout(
      doc([box("b"), port("b.p", "b"), container("c"), port("c.pp", "c"), box("k", { parent: "c" })], [edge("b.p", "c.pp")]),
    );
    expect(placed.find((p) => p.node.id === "b.p")!.label).toBeUndefined();
    expect(placed.find((p) => p.node.id === "c.pp")!.label).toMatchObject({ w: 12, h: 10 });
    expect(placed.find((p) => p.node.id === "b.p")).toMatchObject({ w: 11, h: 11 });
  });

  it("does not place a port with no owner", async () => {
    const { placed } = await layout(doc([box("a"), { id: "p", kind: "port", label: "p" }]));
    expect(placed.map((p) => p.node.id)).toEqual(["a"]);
  });
});

describe("layoutLanes", () => {
  const lane = (id: string) => container(id, { classifier: "swimlane" });
  const action = (id: string, parent?: string, label = "act"): IrNode => ({ id, kind: "action", label, parent });
  const flow = (from: string, to: string, label?: string): IrEdge => ({ from, to, kind: "flow", label });

  it("gives each lane a column and puts its nodes inside it", async () => {
    const { placed } = await layoutLanes(
      doc([lane("L1"), lane("L2"), action("a", "L1"), action("b", "L2")], [flow("a", "b")]),
    );
    const of = (id: string) => placed.find((p) => p.node.id === id)!;
    const w = nodeSize(action("a")).w;
    expect(of("L1")).toMatchObject({ x: 10, y: 10, w: 2 * 28 + w });
    expect(of("L2")).toMatchObject({ x: 10 + 2 * 28 + w, y: 10, w: 2 * 28 + w });
    expect(of("a").x).toBe(of("L1").x + 28);
    expect(of("b").x).toBe(of("L2").x + 28);
    expect(of("a").y).toBeGreaterThanOrEqual(10 + 28 + 10);
    expect(of("L1").y + of("L1").h).toBe(of("b").y + of("b").h + 10);
    expect(of("L2").h).toBe(of("L1").h);
  });

  it("lists leaves first, then partitions, then lanes", async () => {
    const { placed } = await layoutLanes(
      doc([lane("L"), container("part", { parent: "L" }), action("a", "part")]),
    );
    expect(placed.map((p) => p.node.id)).toEqual(["a", "part", "L"]);
  });

  it("draws a partition as the box around its descendants", async () => {
    const { placed } = await layoutLanes(doc([lane("L"), container("part", { parent: "L" }), action("a", "part")]));
    const [a, part] = placed;
    expect(part).toMatchObject({
      x: a.x - 18,
      y: a.y - 22 - 6,
      w: a.w + 2 * 18,
      h: a.h + 22 + 6 + 9,
    });
  });

  it("skips a partition with nothing in it", async () => {
    const { placed } = await layoutLanes(doc([lane("L"), container("part", { parent: "L" }), action("a", "L")]));
    expect(placed.map((p) => p.node.id)).toEqual(["a", "L"]);
  });

  it("files a node with no lane in the first lane", async () => {
    const { placed } = await layoutLanes(doc([lane("L1"), lane("L2"), action("a")]));
    const a = placed.find((p) => p.node.id === "a")!;
    expect(a.x).toBe(10 + 28);
  });

  it("runs a chain straight down its lane with a two-point route", async () => {
    const { placed, routes } = await layoutLanes(doc([lane("L"), action("a", "L"), action("b", "L")], [flow("a", "b")]));
    const [a, b] = placed;
    expect(a.x).toBe(b.x);
    const cx = Math.round(a.x + a.w / 2);
    expect(routes.get(0)!.points).toEqual([
      { x: cx, y: a.y + a.h },
      { x: cx, y: b.y },
    ]);
    expect(routes.get(0)!.label).toBeUndefined();
  });

  it("crosses lanes through the middle of the gap, label on the right going right", async () => {
    const { placed, routes } = await layoutLanes(
      doc([lane("L1"), lane("L2"), action("a", "L1"), action("b", "L2")], [flow("a", "b", "yes")]),
    );
    const a = placed.find((p) => p.node.id === "a")!;
    const b = placed.find((p) => p.node.id === "b")!;
    const sx = Math.round(a.x + a.w / 2);
    const tx = Math.round(b.x + b.w / 2);
    const y0 = a.y + a.h;
    const mid = Math.round((y0 + b.y) / 2);
    const route = routes.get(0)!;
    expect(route.points).toEqual([
      { x: sx, y: y0 },
      { x: sx, y: mid },
      { x: tx, y: mid },
      { x: tx, y: b.y },
    ]);
    expect(route.label).toEqual({ x: sx + 6, y: y0 + 13, w: 3 * 7, h: 14 });
  });

  it("puts the label on the left when the route goes left", async () => {
    const { placed, routes } = await layoutLanes(
      doc([lane("L1"), lane("L2"), action("a", "L2"), action("b", "L1")], [flow("a", "b", "no")]),
    );
    const a = placed.find((p) => p.node.id === "a")!;
    const sx = Math.round(a.x + a.w / 2);
    expect(routes.get(0)!.label).toMatchObject({ x: sx - 6 - 2 * 7, w: 2 * 7 });
  });

  it("sends back edges through staggered channels on the right", async () => {
    // Two 2-cycles: the router lays each out downwards, so exactly one edge of
    // each runs back up, whichever one it picks.
    const edges = [flow("a", "b", "again"), flow("b", "a", "again"), flow("c", "d", "again"), flow("d", "c", "again")];
    const { placed, routes } = await layoutLanes(
      doc([lane("L"), action("a", "L"), action("b", "L"), action("c", "L"), action("d", "L")], edges),
    );
    const of = (id: string) => placed.find((p) => p.node.id === id)!;
    const back = edges
      .map((e, index) => ({ index, s: of(e.from), t: of(e.to) }))
      .filter(({ s, t }) => t.y < s.y + s.h);
    expect(back).toHaveLength(2);
    back.forEach(({ index, s, t }, k) => {
      const channel = Math.max(s.x + s.w, t.x + t.w) + 18 + 10 * k;
      const sy = Math.round(s.y + s.h / 2);
      const ty = Math.round(t.y + t.h / 2);
      const route = routes.get(index)!;
      expect(route.points).toEqual([
        { x: s.x + s.w, y: sy },
        { x: channel, y: sy },
        { x: channel, y: ty },
        { x: t.x + t.w, y: ty },
      ]);
      expect(route.label).toEqual({ x: channel + 4, y: Math.round((sy + ty) / 2), w: 5 * 7, h: 14 });
    });
  });

  it("routes only flow relations between placed leaves", async () => {
    const { routes } = await layoutLanes(
      doc(
        [lane("L"), action("a", "L"), action("b", "L")],
        [edge("a", "b", { kind: "association" }), flow("a", "ghost"), flow("a", "b")],
      ),
    );
    expect([...routes.keys()]).toEqual([2]);
  });

  it("centres the narrower band of a lane under the widest", async () => {
    const { placed } = await layoutLanes(
      doc([lane("L"), action("wide", "L", "a much wider action label"), action("thin", "L", "x")], [flow("wide", "thin")]),
    );
    const wide = placed.find((p) => p.node.id === "wide")!;
    const thin = placed.find((p) => p.node.id === "thin")!;
    expect(Math.abs(wide.x + wide.w / 2 - (thin.x + thin.w / 2))).toBeLessThanOrEqual(1);
    expect(thin.x).toBeGreaterThan(wide.x);
  });
});

describe("arrowScale", () => {
  it("defaults to the natural size", () => {
    expect(arrowScale(undefined)).toBe(1);
    expect(arrowScale({})).toBe(1);
    expect(arrowScale({ "--pr-stroke": "2" })).toBe(1);
  });

  it("reads the token", () => {
    expect(arrowScale({ "--pr-arrow-size": "0.7" })).toBe(0.7);
    expect(arrowScale({ "--pr-arrow-size": "4" })).toBe(4);
  });

  it("caps it at four", () => {
    expect(arrowScale({ "--pr-arrow-size": "10" })).toBe(4);
  });

  it.each(["0", "-1", "big", "Infinity", ""])("falls back to natural for %j", (raw) => {
    expect(arrowScale({ "--pr-arrow-size": raw })).toBe(1);
  });
});

describe("markers", () => {
  it("declares every marker under the diagram's prefix", () => {
    const ids = [...markers("px-").matchAll(/<marker id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["px-tri", "px-diamond-filled", "px-diamond", "px-arrow", "px-tri-solid"]);
  });

  it("keeps the natural size by default", () => {
    expect(markers("p")).toContain('id="ptri" viewBox="0 0 14 12" refX="13" refY="6" markerWidth="14" markerHeight="12"');
  });

  it("scales sizes, rounded to two decimals, and never the viewBox", () => {
    const half = markers("p", 0.5);
    expect(half).toContain('viewBox="0 0 14 12" refX="13" refY="6" markerWidth="7" markerHeight="6"');
    expect(markers("p", 0.33)).toContain('markerWidth="4.62" markerHeight="3.96"');
  });
});

describe("anchor", () => {
  const p = at(box("p"), 100, 100, 40, 20);

  it("takes the top centre when the other sits above", () => {
    expect(anchor(p, at(box("o"), 500, 0, 10, 100))).toEqual({ x: 120, y: 100 });
  });

  it("takes the bottom centre when the other sits below", () => {
    expect(anchor(p, at(box("o"), 0, 120, 10, 10))).toEqual({ x: 120, y: 120 });
  });

  it("takes a side's middle when they overlap vertically", () => {
    expect(anchor(p, at(box("o"), 300, 105, 10, 10))).toEqual({ x: 140, y: 110 });
    expect(anchor(p, at(box("o"), 0, 105, 10, 10))).toEqual({ x: 100, y: 110 });
  });

  it("counts an other starting on the centre line as being to the right", () => {
    expect(anchor(p, at(box("o"), 120, 105, 10, 10))).toEqual({ x: 140, y: 110 });
  });
});

describe("classifierOf", () => {
  it("prefers the declared classifier", () => {
    expect(classifierOf(box("x", { classifier: "enum", stereotype: "function" }))).toBe("enum");
  });

  it("reads the function stereotype as a classifier, and only that one", () => {
    expect(classifierOf(box("x", { stereotype: "function" }))).toBe("function");
    expect(classifierOf(box("x", { stereotype: "service" }))).toBeUndefined();
    expect(classifierOf(box("x"))).toBeUndefined();
  });
});

describe("sideOf", () => {
  it("returns the declared side whatever the direction", () => {
    expect(sideOf(port("p", "b", { side: "north", direction: "out" }))).toBe("north");
    expect(sideOf(port("p", "b", { side: "west", direction: "out" }))).toBe("west");
  });

  it("derives it from the direction otherwise, west by default", () => {
    expect(sideOf(port("p", "b", { direction: "out" }))).toBe("east");
    expect(sideOf(port("p", "b", { direction: "in" }))).toBe("west");
    expect(sideOf(port("p", "b"))).toBe("west");
  });
});

describe("emitNode", () => {
  const out = (node: IrNode, x = 100, y = 200, w = 80, h = 40, label?: { x: number; y: number; w: number; h: number }) =>
    emitNode(at(node, x, y, w, h, label), "px-");

  it("carries the prefixed id, the logical id and the classes", () => {
    const svg = out(box("a<b", { classifier: "enum", stereotype: "my stereo!", abstract: true }));
    expect(svg).toContain('<g id="px-a&lt;b" data-id="a&lt;b"');
    expect(svg).toContain('class="pr-box pr-classifier-enum pr-stereotype-my-stereo- pr-abstract"');
    expect(svg.endsWith("</g>")).toBe(true);
  });

  it("wraps in a link, with tooltip and references, when it carries them", () => {
    const svg = out(box("a", { href: "x.html", title: "tip", refs: { req: ["R1", "R2"] } }));
    expect(svg.startsWith('<a href="x.html" class="pr-link">')).toBe(true);
    expect(svg).toContain("<title>tip</title>");
    expect(svg).toContain('data-ref-req="R1 R2"');
  });

  it("emits no anchor or title when there is none", () => {
    const svg = out(box("a"));
    expect(svg).not.toContain("<a ");
    expect(svg).not.toContain("<title>");
  });

  it("draws a west port's name to the left, end-anchored, above the square", () => {
    const svg = out(port("b.in", "b", { direction: "in" }), 100, 200, 11, 11);
    expect(svg).toContain('class="pr-port"');
    expect(svg).toContain('<rect x="100" y="200" width="11" height="11"/>');
    expect(svg).toContain('<text class="pr-port-label" x="98" y="197" text-anchor="end">in</text>');
  });

  it("draws an east port's name to the right and marks it as output", () => {
    const svg = out(port("b.out", "b", { direction: "out" }), 100, 200, 11, 11);
    expect(svg).toContain('class="pr-port pr-port-out"');
    expect(svg).toContain('<text class="pr-port-label" x="113" y="197">out</text>');
  });

  it("draws a port's name in the room the layout reserved for it", () => {
    const room = { x: 50, y: 60, w: 30, h: 10 };
    expect(out(port("c.i", "c", { direction: "in" }), 100, 200, 11, 11, room)).toContain(
      '<text class="pr-port-label" x="50" y="69">i</text>',
    );
    expect(out(port("c.o", "c", { direction: "out" }), 100, 200, 11, 11, room)).toContain(
      '<text class="pr-port-label" x="80" y="69" text-anchor="end">o</text>',
    );
  });

  it("draws a swimlane with a separator and a centred header", () => {
    const svg = out(container("L", { classifier: "swimlane" }));
    expect(svg).toContain('<rect x="100" y="200" width="80" height="40"/>');
    expect(svg).toContain('<line class="pr-sep" x1="100" y1="228" x2="180" y2="228"/>');
    expect(svg).toContain('<text class="pr-header" x="140" y="218" text-anchor="middle">L</text>');
  });

  it("draws a plain container as a rounded frame with its header in the corner", () => {
    const svg = out(container("ns"));
    expect(svg).toContain('<rect x="100" y="200" width="80" height="40" rx="6"/>');
    expect(svg).toContain('<text class="pr-header" x="110" y="215">ns</text>');
    expect(svg).not.toContain("pr-sep");
  });

  it("draws an action's lines centred, one row each", () => {
    const svg = out({ id: "a", kind: "action", label: "one\\ntwo" });
    expect(svg).toContain('rx="10"');
    expect(svg).toContain('<text x="140" y="218">one</text>');
    expect(svg).toContain('<text x="140" y="236">two</text>');
  });

  it("draws a decision as a diamond, with text only when labelled", () => {
    const labelled = out({ id: "d", kind: "decision", label: "ok?" });
    expect(labelled).toContain('<path d="M140,200 L180,220 L140,240 L100,220 Z"/>');
    expect(labelled).toContain('<text x="140" y="224">ok?</text>');
    expect(out({ id: "d", kind: "decision", label: "" })).not.toContain("<text");
  });

  it("draws a start as a filled circle", () => {
    expect(out({ id: "s", kind: "start", label: "" }, 0, 0, 20, 20)).toContain('<circle cx="10" cy="10" r="9"/>');
  });

  it("draws a stop as ring and core, and an `end` classifier as ring and cross", () => {
    const stop = out({ id: "e", kind: "end", label: "" }, 0, 0, 24, 24);
    expect(stop).toContain('<circle class="pr-ring" cx="12" cy="12" r="11"/>');
    expect(stop).toContain('<circle class="pr-core" cx="12" cy="12" r="7"/>');
    expect(stop).not.toContain("pr-cross");
    const crossed = out({ id: "e", kind: "end", label: "", classifier: "end" }, 0, 0, 24, 24);
    expect(crossed).toContain('class="pr-cross"');
    expect(crossed).not.toContain("pr-core");
  });

  it("draws a bar as a slightly rounded rectangle", () => {
    expect(out({ id: "b", kind: "bar", label: "" }, 1, 2, 120, 6)).toContain('<rect x="1" y="2" width="120" height="6" rx="2"/>');
  });

  it("draws a note with its fold and its lines", () => {
    const svg = out({ id: "n", kind: "note", label: "a<b\nc" });
    expect(svg).toContain('<path d="M100,200 H171 L180,209 V240 H100 Z"/>');
    expect(svg).toContain('<path d="M171,200 V209 H180"/>');
    expect(svg).toContain('<text x="110" y="222">a&lt;b</text>');
    expect(svg).toContain('<text x="110" y="240">c</text>');
  });

  it.each([
    [{}, "C"],
    [{ classifier: "interface" }, "I"],
    [{ classifier: "function" }, "f"],
    [{ stereotype: "function" }, "f"],
    [{ classifier: "widget" }, "W"],
    [{ abstract: true }, "A"],
    [{ abstract: true, classifier: "enum" }, "E"],
  ] as [Partial<IrNode>, string][])("badges a box with %j as %s", (extra, letter) => {
    expect(out(box("a", extra))).toContain(`text-anchor="middle">${letter}</text>`);
  });

  it("writes the stereotype above the header and pushes the header down a row", () => {
    const svg = out(box("a", { stereotype: "s" }));
    expect(svg).toContain('<text class="pr-stereo" x="110" y="220">«s»</text>');
    expect(svg).toContain('<text class="pr-header" x="130" y="240">a</text>');
    expect(out(box("a"))).toContain('<text class="pr-header" x="130" y="222">a</text>');
  });

  it("makes the header band the full height without compartments", () => {
    expect(out(box("a"))).toContain("V240 H100");
  });

  it("draws compartments: a separator each, and a dot for a member's visibility", () => {
    const svg = out(box("a", { sections: [["+f: int", "plain"], ["-g()"]] }));
    expect(svg.match(/class="pr-sep"/g)).toHaveLength(2);
    expect(svg).toContain('class="pr-vis pr-vis-public"');
    expect(svg).toContain('class="pr-vis pr-vis-private"');
    expect(svg.match(/class="pr-vis /g)).toHaveLength(2);
    // a member with visibility is indented past its dot, one without is not
    expect(svg).toMatch(/<text x="122" y="\d+"><tspan class="pr-name">f<\/tspan>/);
    expect(svg).toMatch(/<text x="110" y="\d+"><tspan class="pr-name">plain<\/tspan>/);
  });
});

describe("emitEdge", () => {
  const a = at(box("a"), 0, 0, 100, 50);
  const b = at(box("b"), 0, 200, 100, 50);
  const byId = new Map([
    ["a", a],
    ["b", b],
  ]);

  it("draws nothing when an end was not placed", () => {
    expect(emitEdge(edge("a", "ghost"), byId, "p-")).toEqual({ path: "", label: "" });
    expect(emitEdge(edge("ghost", "b"), byId, "p-")).toEqual({ path: "", label: "" });
  });

  it("falls back to a straight anchored line without a route", () => {
    const { path, label } = emitEdge(edge("a", "b"), byId, "p-");
    expect(path).toContain('<path class="pr-edge-hit" d="M50,50 L50,200"/>');
    expect(path).toContain('<path class="pr-edge pr-edge-association" d="M50,50 L50,200" marker-end="url(#p-arrow)"/>');
    expect(label).toBe("");
  });

  it("falls back as well when the route has fewer than two points", () => {
    const { path } = emitEdge(edge("a", "b"), byId, "p-", { points: [{ x: 1, y: 1 }] });
    expect(path).toContain('d="M50,50 L50,200"');
  });

  it("follows the route it was given", () => {
    const route = { points: [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }] };
    expect(emitEdge(edge("a", "b"), byId, "p-", route).path).toContain('d="M1,2 L3,4 L5,6"');
  });

  it.each([
    ["composition", "diamond-filled"],
    ["aggregation", "diamond"],
  ] as const)("draws a %s from the part to the whole", (kind, marker) => {
    const route = { points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] };
    const { path } = emitEdge(edge("a", "b", { kind }), byId, "p-", route);
    expect(path).toContain('d="M3,4 L1,2"');
    expect(path).toContain(`marker-end="url(#p-${marker})"`);
    expect(route.points[0]).toEqual({ x: 1, y: 2 });
  });

  it.each([
    ["inheritance", "tri"],
    ["realization", "tri"],
    ["dependency", "arrow"],
    ["flow", "tri-solid"],
  ] as const)("marks a %s with %s", (kind, marker) => {
    expect(emitEdge(edge("a", "b", { kind }), byId, "p-").path).toContain(`marker-end="url(#p-${marker})"`);
  });

  it("gives an attachment no marker", () => {
    expect(emitEdge(edge("a", "b", { kind: "attachment" }), byId, "p-").path).not.toContain("marker-end");
  });

  it("carries identity, references and tooltip on the group, the link around it", () => {
    const { path } = emitEdge(
      edge("a", "b", { title: "why", refs: { req: "R1" }, href: "x.html" }),
      byId,
      "p-",
    );
    expect(path.startsWith('<a href="x.html" class="pr-link"><g class="pr-edge-group" data-from="a" data-to="b" data-ref-req="R1"><title>why</title>')).toBe(true);
  });

  it("writes a label where the router put it", () => {
    const route = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], label: { x: 77, y: 88, w: 10, h: 10 } };
    expect(emitEdge(edge("a", "b", { label: "a<b" }), byId, "p-", route).label).toBe(
      '<text class="pr-edge-label" x="77" y="88">a&lt;b</text>',
    );
  });

  it("writes an unplaced label beside the middle of the longest segment", () => {
    const route = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 100 }, { x: 20, y: 100 }] };
    expect(emitEdge(edge("a", "b", { label: "t" }), byId, "p-", route).label).toBe(
      '<text class="pr-edge-label" x="16" y="46">t</text>',
    );
  });

  it("writes a multi-line label as one tspan per line, each a row apart", () => {
    const route = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], label: { x: 7, y: 8, w: 1, h: 1 } };
    expect(emitEdge(edge("a", "b", { label: "one\ntwo" }), byId, "p-", route).label).toBe(
      '<text class="pr-edge-label" x="7" y="8"><tspan x="7" dy="0">one</tspan><tspan x="7" dy="14">two</tspan></text>',
    );
  });
});

describe("danglingNotice", () => {
  const placed = [at(box("a")), at(box("b"))];

  it("stays quiet when every end was placed", () => {
    expect(danglingNotice(doc([], [edge("a", "b")]), placed)).toBeUndefined();
  });

  it("uses the singular for one relation and one name", () => {
    expect(danglingNotice(doc([], [edge("a", "x")]), placed)).toBe(
      "1 relation not drawn: x is not declared in this diagram.",
    );
  });

  it("counts relations, not names, and names each missing end once", () => {
    expect(danglingNotice(doc([], [edge("a", "x"), edge("x", "y")]), placed)).toBe(
      "2 relations not drawn: x, y are not declared in this diagram.",
    );
  });

  it("names four and counts the rest", () => {
    const edges = ["p", "q", "r", "s", "t", "u"].map((n) => edge("a", n));
    expect(danglingNotice(doc([], edges), placed)).toBe(
      "6 relations not drawn: p, q, r, s and 2 more are not declared in this diagram.",
    );
  });
});

describe("unportedNotice", () => {
  const ctl = box("sys.Ctl");
  const ports = [port("sys.Ctl.i", "sys.Ctl", { direction: "in" }), port("sys.Ctl.o", "sys.Ctl", { direction: "out" })];
  const other = box("Other");
  const placed = [at(ctl), at(other), ...ports.map((p) => at(p))];

  it("stays quiet when relations go through ports or the block has none", () => {
    const ir = doc([ctl, other, ...ports], [edge("Other", "sys.Ctl.i"), edge("sys.Ctl.o", "Other")]);
    expect(unportedNotice(ir, placed)).toBeUndefined();
    expect(unportedNotice(doc([box("a"), box("b")], [edge("a", "b")]), [at(box("a")), at(box("b"))])).toBeUndefined();
  });

  it("names the block by its last segment and the ports on the incoming side", () => {
    const ir = doc([ctl, other, ...ports], [edge("Other", "sys.Ctl")]);
    const text = unportedNotice(ir, placed)!;
    expect(text.startsWith("1 relation ")).toBe(true);
    expect(text.endsWith("instead of one of its ports: Ctl (i). Name the port, as in Block::port.")).toBe(true);
  });

  it("names the outgoing ports for a relation leaving the block", () => {
    const ir = doc([ctl, other, ...ports], [edge("sys.Ctl", "Other")]);
    expect(unportedNotice(ir, placed)).toContain(": Ctl (o).");
  });

  it("merges both sides of a block without repeating a port", () => {
    const ir = doc([ctl, other, ...ports], [edge("Other", "sys.Ctl"), edge("sys.Ctl", "Other"), edge("Other", "sys.Ctl")]);
    const text = unportedNotice(ir, placed)!;
    expect(text.startsWith("3 relations reach")).toBe(true);
    expect(text).toContain(": Ctl (i, o).");
  });

  it("counts a relation between two blocks once and names both", () => {
    const b1 = box("b1");
    const b2 = box("b2");
    const ps = [port("b1.o", "b1", { direction: "out" }), port("b2.i", "b2", { direction: "in" })];
    const text = unportedNotice(doc([b1, b2, ...ps], [edge("b1", "b2")]), [at(b1), at(b2)])!;
    expect(text.startsWith("1 relation ")).toBe(true);
    expect(text).toContain("b2 (i); b1 (o)");
  });

  it("does not complain about a side the block offers no port on", () => {
    const b = box("b");
    const ir = doc([b, other, port("b.o", "b", { direction: "out" })], [edge("Other", "b")]);
    expect(unportedNotice(ir, [at(b), at(other)])).toBeUndefined();
  });

  it("ignores a block that was not drawn", () => {
    const ir = doc([ctl, other, ...ports], [edge("Other", "sys.Ctl")]);
    expect(unportedNotice(ir, [at(other)])).toBeUndefined();
  });

  it("names four blocks and counts the rest", () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    const nodes = names.flatMap((n) => [box(n), port(`${n}.i`, n, { direction: "in" })]);
    const ir = doc([other, ...nodes], names.map((n) => edge("Other", n)));
    const text = unportedNotice(ir, [at(other), ...names.map((n) => at(box(n)))])!;
    expect(text).toContain("a (i); b (i); c (i); d (i) and 2 more.");
  });
});

describe("emit", () => {
  const viewBox = (svg: string) => /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);

  it("frames the content's bounding box plus the pad", () => {
    const svg = emit(doc([box("a")]), [at(box("a"), 10, 10, 100, 50)], new Map());
    expect(viewBox(svg)).toEqual([0, 0, 120, 70]);
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("stretches the frame over routes and their labels", () => {
    const route = { points: [{ x: 500, y: 20 }, { x: 500, y: 40 }] };
    expect(viewBox(emit(doc([box("a")]), [at(box("a"), 10, 10, 100, 50)], new Map([[0, route]])))).toEqual([0, 0, 510, 70]);
    const labelled = {
      points: [{ x: 20, y: 20 }, { x: 40, y: 20 }],
      label: { x: 200, y: 300, w: 50, h: 14 },
    };
    expect(viewBox(emit(doc([box("a")]), [at(box("a"), 10, 10, 100, 50)], new Map([[0, labelled]])))).toEqual([0, 0, 260, 310]);
  });

  it("leaves room for a port's outside name, not for one laid out inside", () => {
    const west = port("b.name", "b", { direction: "in" });
    const outside = emit(doc([west]), [at(west, 100, 100, 11, 11)], new Map());
    expect(viewBox(outside)[0]).toBe(100 - (4 * 6 + 4) - 10);
    expect(viewBox(outside)[1]).toBe(100 - 14 - 10);
    const east = port("b.name", "b", { direction: "out" });
    const right = emit(doc([east]), [at(east, 100, 100, 11, 11)], new Map());
    const [minX, , width] = viewBox(right);
    expect(minX + width).toBe(100 + 11 + 28 + 10);
    const inside = emit(doc([west]), [at(west, 100, 100, 11, 11, { x: 100, y: 100, w: 1, h: 1 })], new Map());
    expect(viewBox(inside)[0]).toBe(90);
  });

  it("says so when there is nothing to draw", () => {
    const svg = emit(doc([]), [], new Map());
    expect(svg).toContain(">Nothing to draw.</text>");
    expect(viewBox(svg)).toEqual([-10, -10, 16 * 8 + 20 + 20, 18 + 20 - 4 + 20]);
  });

  it("shows the producer's notice alone when nothing was drawn, even with dangling edges", () => {
    const svg = emit(doc([], [edge("a", "b")], { notice: "not drawn: gantt" }), [], new Map());
    expect(svg).toContain(">not drawn: gantt</text>");
    expect(svg).not.toContain("Nothing to draw.");
    expect(svg).not.toContain("not declared");
  });

  it("stacks the producer's, the dangling and the port notice below the content", () => {
    const b = box("b");
    const ps = port("b.i", "b", { direction: "in" });
    const a = box("a");
    const ir = doc([a, b, ps], [edge("a", "b"), edge("a", "ghost")], { notice: "heads up" });
    const svg = emit(ir, [at(a, 10, 10, 50, 50), at(b, 10, 100, 50, 50)], new Map());
    const texts = [...svg.matchAll(/<g class="pr-notice"><rect x="10" y="170"[^]*?<\/g>/g)];
    expect(texts).toHaveLength(1);
    const lines = [...texts[0][0].matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(lines[0]).toBe("heads up");
    expect(lines[1]).toContain("1 relation not drawn: ghost is not declared");
    expect(lines[2]).toContain("instead of one of its ports: b (i)");
  });

  it("paints containers outer-first, then edges, leaves and edge labels", () => {
    const outer = container("outer");
    const inner = container("inner", { parent: "outer" });
    const a = box("a");
    const b = box("b");
    const ir = doc([outer, inner, a, b], [edge("a", "b", { label: "the-label" })]);
    const svg = emit(ir, [at(a, 0, 0), at(b, 0, 200), at(inner), at(outer)], new Map());
    const order = ['data-id="outer"', 'data-id="inner"', 'class="pr-edge-group"', 'data-id="a"', 'data-id="b"', ">the-label<"].map((s) =>
      svg.indexOf(s),
    );
    expect(order.every((v) => v >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it("uses each edge's own route by its index", () => {
    const a = box("a");
    const b = box("b");
    const route = { points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] };
    const svg = emit(doc([a, b], [edge("a", "b", { label: "skip" }), edge("b", "a")]), [at(a), at(b, 0, 200)], new Map([[1, route]]));
    expect(svg).toContain('d="M1,2 L3,4"');
    expect(svg.match(/d="M1,2 L3,4"/g)).toHaveLength(2);
  });

  it("prefixes ids from the title, so two diagrams do not collide", () => {
    const a = box("a");
    const one = emit(doc([a], [], { title: "one" }), [at(a)], new Map());
    const two = emit(doc([a], [], { title: "two" }), [at(a)], new Map());
    const prefix = (s: string) => /<g id="([^"]*)a" data-id="a"/.exec(s)![1];
    expect(prefix(one)).not.toBe(prefix(two));
    expect(one).toContain(`<marker id="${prefix(one)}tri"`);
  });

  it("escapes the title and leaves it out when absent", () => {
    expect(emit(doc([], [], { title: "a<b" }), [], new Map())).toContain("<title>a&lt;b</title>");
    expect(emit(doc([]), [], new Map())).not.toContain("<title>");
  });

  it("bakes the tokens in, the arrow size into the markers", () => {
    const a = box("a");
    const svg = emit(doc([a]), [at(a)], new Map(), { "--pr-stroke": "#123", "--pr-arrow-size": "0.5" });
    expect(svg).toContain("--pr-stroke: #123;");
    expect(svg).toContain('refX="13" refY="6" markerWidth="7" markerHeight="6"');
  });
});

describe("renderSvg", () => {
  const rectOf = (svg: string, id: string) => {
    const m = new RegExp(`data-id="${id}"[^>]*>(?:<title>[^<]*</title>)?<rect x="(-?[\\d.]+)" y="(-?[\\d.]+)"`).exec(svg)!;
    return { x: Number(m[1]), y: Number(m[2]) };
  };

  it("rejects an invalid document rather than drawing it", async () => {
    await expect(renderSvg({ ir: 2, nodes: [], edges: [] })).rejects.toBeInstanceOf(IrValidationError);
    await expect(renderSvg({ nodes: [] })).rejects.toBeInstanceOf(IrValidationError);
  });

  it("draws the same bytes for the same document", async () => {
    const ir = doc([box("a"), box("b"), box("c")], [edge("a", "b", { label: "x" }), edge("c", "b", { kind: "inheritance" })]);
    expect(await renderSvg(ir)).toBe(await renderSvg(structuredClone(ir)));
  });

  it("draws an empty document as a notice", async () => {
    expect(await renderSvg(doc([]))).toContain("Nothing to draw.");
  });

  it("bundles parallel relations before drawing", async () => {
    const svg = await renderSvg(doc([box("a"), box("b")], [edge("a", "b", { label: "one" }), edge("a", "b", { label: "two" })]));
    expect(svg.match(/class="pr-edge-group"/g)).toHaveLength(1);
    expect(svg).toContain(">one</tspan>");
    expect(svg).toContain(">two</tspan>");
  });

  it("switches to the time-axis layout on a lifeline, ignoring positions", async () => {
    const ir = doc(
      [
        { id: "a", kind: "lifeline", label: "A" },
        { id: "b", kind: "lifeline", label: "B" },
      ],
      [{ from: "a", to: "b", kind: "message", order: 1, label: "hi" }],
    );
    const svg = await renderSvg(ir);
    expect(svg).toContain('class="pr-lifeline');
    expect(await renderSvg(ir, { positions: { a: { dx: 100, dy: 100 } } })).toBe(svg);
  });

  it("switches to lane columns on a swimlane", async () => {
    const svg = await renderSvg(
      doc(
        [
          container("L", { classifier: "swimlane" }),
          { id: "a", kind: "action", label: "a", parent: "L" },
          { id: "b", kind: "action", label: "b", parent: "L" },
        ],
        [{ from: "a", to: "b", kind: "flow" }],
      ),
    );
    expect(svg).toContain('class="pr-container pr-classifier-swimlane"');
    expect(svg).toContain('class="pr-edge pr-edge-flow"');
    expect(svg).toContain('class="pr-sep"');
  });

  it("moves a dragged node and its edges fall back to anchored lines", async () => {
    const ir = doc([box("a"), box("b")], [edge("a", "b")]);
    const base = await renderSvg(ir);
    const moved = await renderSvg(ir, { positions: { b: { dx: 300, dy: 40 } } });
    const before = rectOf(base, "b");
    const after = rectOf(moved, "b");
    expect(after).toEqual({ x: before.x + 300, y: before.y + 40 });
    expect(rectOf(moved, "a")).toEqual(rectOf(base, "a"));
    const d = /class="pr-edge pr-edge-association" d="([^"]+)"/.exec(moved)![1];
    expect(d.split(" ")).toHaveLength(2);
  });

  it("grows a container around a dragged child", async () => {
    const ir = doc([container("c"), box("a", { parent: "c" })]);
    const moved = await renderSvg(ir, { positions: { a: { dx: 500, dy: 0 } } });
    const a = rectOf(moved, "a");
    const c = /data-id="c"[^>]*><rect x="(-?\d+)" y="-?\d+" width="(\d+)"/.exec(moved)!;
    const width = Number(/data-id="a"[^>]*><rect x="-?\d+" y="-?\d+" width="(\d+)"/.exec(moved)![1]);
    expect(Number(c[1]) + Number(c[2])).toBe(a.x + width + 18);
  });

  it("treats empty positions as no drag at all", async () => {
    const ir = doc([box("a"), box("b")], [edge("a", "b")]);
    expect(await renderSvg(ir, { positions: {} })).toBe(await renderSvg(ir));
  });

  it("applies the tokens it was given", async () => {
    const svg = await renderSvg(doc([box("a")]), { tokens: { "--pr-edge-width": "3" } });
    expect(svg).toContain("--pr-edge-width: 3;");
  });
});

describe("joinAtMerges", () => {
  // a merge diamond at (190..210, 300..320), its top corner at (200, 300)
  const merge = { node: { id: "m", kind: "decision" as const, label: "", classifier: "merge" }, x: 190, y: 300, w: 20, h: 20 };
  const action = (id: string, x: number) => ({ node: { id, kind: "action" as const, label: id }, x: x - 30, y: 200, w: 60, h: 40 });
  const into = (x: number) => ({ points: [{ x, y: 240 }, { x, y: 270 }, { x: 200, y: 270 }, { x: 200, y: 300 }] });
  const ir = (from: string[]): RenderIr => ({
    nodes: [],
    edges: from.map((f) => ({ from: f, to: "m", kind: "flow" as const })),
  }) as unknown as RenderIr;
  const bar = 300 - JOIN_GAP;

  it("drops every branch onto one bar above the diamond, the one nearest its middle carrying the only arrowhead", () => {
    const placed = [action("a", 50), action("b", 190), action("c", 350), merge];
    const routes = new Map([[0, into(50)], [1, into(190)], [2, into(350)]]);
    joinAtMerges(ir(["a", "b", "c"]), placed, routes);
    expect(routes.get(0)).toEqual({ points: [{ x: 50, y: 240 }, { x: 50, y: bar }, { x: 200, y: bar }], label: undefined, head: false });
    expect(routes.get(1)).toEqual({ points: [{ x: 190, y: 240 }, { x: 190, y: bar }, { x: 200, y: bar }, { x: 200, y: 300 }], label: undefined, head: true });
    expect(routes.get(2)).toEqual({ points: [{ x: 350, y: 240 }, { x: 350, y: bar }, { x: 200, y: bar }], label: undefined, head: false });
    expect([...routes.values()].filter((r) => r.head !== false)).toHaveLength(1);
  });

  it("lets a carrier a few pixels off the diamond's middle leave its node under the corner and go straight in", () => {
    const routes = new Map([[0, into(50)], [1, into(197)]]);
    joinAtMerges(ir(["a", "b"]), [action("a", 50), action("b", 197), merge], routes);
    expect(routes.get(1)?.points).toEqual([{ x: 200, y: 240 }, { x: 200, y: bar }, { x: 200, y: 300 }]);
    expect(routes.get(0)?.points).toEqual([{ x: 50, y: 240 }, { x: 50, y: bar }, { x: 200, y: bar }]);
  });

  it("moves a joined branch's label beside its new way down, keeping its size", () => {
    const routes = new Map([
      [0, { ...into(50), label: { x: 150, y: 265, w: 20, h: 14 } }],
      [1, into(350)],
    ]);
    joinAtMerges(ir(["a", "c"]), [action("a", 50), action("c", 350), merge], routes);
    expect(routes.get(0)?.label).toEqual({ x: 56, y: 253, w: 20, h: 14 });
  });

  it("leaves a merge with one branch, and a branch whose way down would cross a node, as they were", () => {
    const lone = new Map([[0, into(50)]]);
    joinAtMerges(ir(["a"]), [action("a", 50), merge], lone);
    expect(lone.get(0)).toEqual(into(50));
    // a box between c and the bar, and c's route not ending on a level piece: c keeps its route, a and b still join
    const wall = { node: { id: "w", kind: "action" as const, label: "w" }, x: 330, y: 250, w: 40, h: 20 };
    const bent = { points: [{ x: 350, y: 240 }, { x: 350, y: 290 }, { x: 200, y: 290 }, { x: 205, y: 300 }] };
    const routes = new Map([[0, into(50)], [1, into(190)], [2, bent]]);
    joinAtMerges(ir(["a", "b", "c"]), [action("a", 50), action("b", 190), action("c", 350), wall, merge], routes);
    expect(routes.get(2)).toEqual(bent);
    expect(routes.get(0)?.head).toBe(false);
    expect(routes.get(1)?.head).toBe(true);
  });

  it("joins a branch refused its straight drop on its own route's last level piece, the bar moving to that level", () => {
    // c's drop at x 350 is blocked by the wall; its route runs level at 270, then down into the corner
    const wall = { node: { id: "w", kind: "action" as const, label: "w" }, x: 330, y: 250, w: 40, h: 10 };
    const own = { points: [{ x: 350, y: 240 }, { x: 350, y: 245 }, { x: 380, y: 245 }, { x: 380, y: 270 }, { x: 205, y: 270 }, { x: 205, y: 300 }], label: { x: 1, y: 2, w: 3, h: 4 } };
    const routes = new Map([[0, into(50)], [1, own]]);
    joinAtMerges(ir(["a", "c"]), [action("a", 50), action("c", 350), wall, merge], routes);
    expect(routes.get(0)).toEqual({ points: [{ x: 50, y: 240 }, { x: 50, y: 270 }, { x: 200, y: 270 }], label: undefined, head: false });
    expect(routes.get(1)?.points).toEqual([...own.points.slice(0, 4), { x: 200, y: 270 }, { x: 200, y: 300 }]);
    expect(routes.get(1)?.head).toBe(true);
    expect(routes.get(1)?.label).toEqual(own.label); // its own route, its own label
  });

  it("cuts a refused branch whose own route comes down into the corner past the bar, and runs it along the bar", () => {
    // c's drop at x 350 is blocked; its route ends with a long way down at x 203 into the corner
    const wall = { node: { id: "w", kind: "action" as const, label: "w" }, x: 330, y: 250, w: 40, h: 10 };
    const own = { points: [{ x: 350, y: 240 }, { x: 350, y: 245 }, { x: 203, y: 245 }, { x: 203, y: 300 }] };
    const routes = new Map([[0, into(50)], [1, own]]);
    joinAtMerges(ir(["a", "c"]), [action("a", 50), action("c", 350), wall, merge], routes);
    expect(routes.get(0)?.points).toEqual([{ x: 50, y: 240 }, { x: 50, y: bar }, { x: 200, y: bar }]);
    // the carrier, 3 px off the middle: its way down moves under the corner
    expect(routes.get(1)?.points).toEqual([{ x: 350, y: 240 }, { x: 350, y: 245 }, { x: 200, y: 245 }, { x: 200, y: bar }, { x: 200, y: 300 }]);
    expect([routes.get(0)?.head, routes.get(1)?.head]).toEqual([false, true]);
  });

  it("keeps a carrier on its level piece when it comes within a few pixels of the middle", () => {
    const wall = { node: { id: "w", kind: "action" as const, label: "w" }, x: 330, y: 250, w: 40, h: 10 };
    const own = { points: [{ x: 350, y: 240 }, { x: 350, y: 245 }, { x: 380, y: 245 }, { x: 380, y: 270 }, { x: 202, y: 270 }, { x: 202, y: 300 }] };
    const routes = new Map([[0, into(50)], [1, own]]);
    joinAtMerges(ir(["a", "c"]), [action("a", 50), action("c", 350), wall, merge], routes);
    expect(routes.get(1)?.points).toEqual([...own.points.slice(0, 4), { x: 200, y: 270 }, { x: 200, y: 300 }]);
  });

  it("leaves a merge with no room above it for the bar as it was", () => {
    const close = { ...merge, y: 245 }; // the branches' nodes end at 240
    const routes = new Map([[0, { points: [{ x: 50, y: 240 }, { x: 200, y: 245 }] }], [1, { points: [{ x: 350, y: 240 }, { x: 200, y: 245 }] }]]);
    const before = structuredClone([...routes]);
    joinAtMerges(ir(["a", "b"]), [action("a", 50), action("c", 350), close], routes);
    expect([...routes]).toEqual(before);
  });
});

describe("emitEdge without a head", () => {
  it("draws a route that ends on a bar without its arrowhead", () => {
    const at = (id: string, y: number) => ({ node: { id, kind: "action" as const, label: id }, x: 0, y, w: 40, h: 20 });
    const byId = new Map([["a", at("a", 0)], ["b", at("b", 100)]]);
    const edge = { from: "a", to: "b", kind: "flow" as const };
    const route = { points: [{ x: 20, y: 20 }, { x: 20, y: 80 }] };
    expect(emitEdge(edge, byId, "p-", route).path).toContain("marker-end");
    expect(emitEdge(edge, byId, "p-", { ...route, head: false }).path).not.toContain("marker-end");
  });
});

describe("loopBackRoutes", () => {
  const at = (id: string, kind: "action" | "decision", x: number, y: number, w = 60, h = 40) => ({ node: { id, kind, label: id }, x, y, w, h });
  const flow = (from: string, to: string, label?: string) => ({ from, to, kind: "flow" as const, ...(label ? { label } : {}) });
  const ir = (nodes: { node: { id: string; kind: string } }[], edges: ReturnType<typeof flow>[]): RenderIr =>
    ({ nodes: nodes.map((n) => n.node), edges }) as unknown as RenderIr;
  const elk = { points: [{ x: 0, y: 0 }, { x: 0, y: -1 }] };

  it("takes a repeat's way back from its condition's right corner up a channel into its entry's right corner, the label at its start", () => {
    const entry = at("e", "decision", 100, 0, 20, 20);
    const body = at("b", "action", 80, 60);
    const cond = at("c", "decision", 90, 140, 40, 20);
    const routes = new Map([[2, elk]]);
    loopBackRoutes(ir([entry, body, cond], [flow("e", "b"), flow("b", "c"), flow("c", "e", "sí")]), [entry, body, cond], routes);
    const x = 140 + BACK_GAP; // right of the body, the widest it passes
    expect(routes.get(2)?.points).toEqual([{ x: 130, y: 150 }, { x, y: 150 }, { x, y: 10 }, { x: 120, y: 10 }]);
    expect(routes.get(2)?.label).toEqual({ x: 134, y: 146, w: 14, h: 14 });
  });

  it("drops a while's way back below its body before the channel", () => {
    const cond = at("c", "decision", 80, 0, 60, 20);
    const body = at("b", "action", 80, 60);
    const routes = new Map([[1, elk]]);
    loopBackRoutes(ir([cond, body], [flow("c", "b"), flow("b", "c")]), [cond, body], routes);
    const x = 140 + BACK_GAP;
    expect(routes.get(1)?.points).toEqual([{ x: 110, y: 100 }, { x: 110, y: 108 }, { x, y: 108 }, { x, y: 10 }, { x: 140, y: 10 }]);
  });

  it("sends a source already right of its target straight up", () => {
    const top = at("t", "action", 0, 0);
    const back = at("s", "action", 120, 100);
    const routes = new Map([[0, elk]]);
    loopBackRoutes(ir([top, back, at("d", "decision", 0, 200)], [flow("s", "t")]), [top, back], routes);
    expect(routes.get(0)?.points).toEqual([{ x: 150, y: 100 }, { x: 150, y: 20 }, { x: 60, y: 20 }]);
  });

  it("goes round the left when a node beside the target takes the right, and keeps its route when both sides are taken", () => {
    const cond = at("c", "decision", 80, 0, 60, 20);
    const body = at("b", "action", 80, 60);
    const right = at("r", "action", 150, 0, 40, 20); // on the right lane, not in the loop
    const routes = new Map([[1, elk]]);
    loopBackRoutes(ir([cond, body, right], [flow("c", "b"), flow("b", "c")]), [cond, body, right], routes);
    const x = 80 - BACK_GAP;
    expect(routes.get(1)?.points).toEqual([{ x: 110, y: 100 }, { x: 110, y: 108 }, { x, y: 108 }, { x, y: 10 }, { x: 80, y: 10 }]);
    const left = at("l", "action", 50, 0, 25, 20); // on the left lane
    const boxed = new Map([[1, elk]]);
    loopBackRoutes(ir([cond, body, right, left], [flow("c", "b"), flow("b", "c")]), [cond, body, right, left], boxed);
    expect(boxed.get(1)).toBe(elk);
  });

  it("runs beside the loop's own nodes, not past a neighbour, and refuses a side where it would cross another edge", () => {
    const cond = at("c", "decision", 80, 0, 60, 20);
    const body = at("b", "action", 80, 60);
    const after = at("n", "action", 200, 60); // the loop's exit, beside the body
    const edges = [flow("c", "b"), flow("b", "c"), flow("c", "n")];
    const free = new Map([[1, elk]]);
    loopBackRoutes(ir([cond, body, after], edges), [cond, body, after], free);
    expect(free.get(1)?.points[2].x).toBe(140 + BACK_GAP); // not past n
    // the exit runs down under the body's drop: the right side would cross it, so the left
    const below = { points: [{ x: 140, y: 10 }, { x: 170, y: 10 }, { x: 170, y: 200 }] };
    const routes = new Map([[1, elk], [2, below]]);
    loopBackRoutes(ir([cond, body, after], edges), [cond, body, after], routes);
    expect(routes.get(1)?.points[2].x).toBe(80 - BACK_GAP);
  });

  it("leaves a diagram without a decision, such as a state machine, as it was", () => {
    const a = at("a", "action", 0, 0);
    const b = at("b", "action", 0, 100);
    const routes = new Map([[1, elk]]);
    loopBackRoutes(ir([a, b], [flow("a", "b"), flow("b", "a")]), [a, b], routes);
    expect(routes.get(1)).toBe(elk);
  });
});

describe("segmentCrosses", () => {
  const n = { node: { id: "n", kind: "action" as const, label: "n" }, x: 10, y: 10, w: 20, h: 20 };
  it("says whether a segment passes through a node, ignoring the skipped ones and a touch on an edge", () => {
    expect(segmentCrosses([n], 0, 20, 40, 20, [])).toBe(true);
    expect(segmentCrosses([n], 0, 20, 40, 20, [n])).toBe(false);
    expect(segmentCrosses([n], 30, 0, 30, 40, [])).toBe(false);
    expect(segmentCrosses([n], 0, 5, 40, 5, [])).toBe(false);
  });
});

describe("routesCross", () => {
  const h = [{ x: 0, y: 10 }, { x: 40, y: 10 }];
  it("counts a crossing and a run along the same line, not a meeting at an end", () => {
    expect(routesCross(h, [{ x: 20, y: 0 }, { x: 20, y: 30 }])).toBe(true);
    expect(routesCross(h, [{ x: 30, y: 10 }, { x: 60, y: 10 }])).toBe(true);
    expect(routesCross(h, [{ x: 40, y: 10 }, { x: 40, y: 30 }])).toBe(false);
    expect(routesCross(h, [{ x: 20, y: 10 }, { x: 20, y: 30 }])).toBe(false);
    expect(routesCross(h, [{ x: 50, y: 0 }, { x: 50, y: 30 }])).toBe(false);
  });
});

describe("loops' exits (PUML-144)", () => {
  const node = (id: string, kind: string) => ({ id, kind, label: id });
  const flow = (from: string, to: string, label?: string) => ({ from, to, kind: "flow" as const, ...(label ? { label } : {}) });
  const doc = (nodes: [string, string][], edges: ReturnType<typeof flow>[]): RenderIr =>
    ({ nodes: nodes.map(([id, kind]) => node(id, kind)), edges }) as unknown as RenderIr;
  // start, while (d), its body (b), what follows (n); edge 2 is the way back, 3 the exit
  const WHILE = doc([["s", "start"], ["d", "decision"], ["b", "action"], ["n", "action"]], [flow("s", "d"), flow("d", "b", "sí"), flow("b", "d"), flow("d", "n", "no")]);
  // repeat: entry (m), body (a), condition (c), what follows (p)
  const REPEAT = doc([["m", "decision"], ["a", "action"], ["c", "decision"], ["p", "action"]], [flow("m", "a"), flow("a", "c"), flow("c", "m"), flow("c", "p")]);
  // backward repeat: ask (q), check (c), warn (w) back to ask, save (g)
  const BACKWARD = doc([["q", "action"], ["c", "decision"], ["w", "action"], ["g", "action"]], [flow("q", "c"), flow("c", "w"), flow("w", "q"), flow("c", "g")]);

  it("finds a loop's own nodes on the paths from its way back's target to its source", () => {
    expect(loopNodes(WHILE, 2)).toEqual(new Set(["d", "b"]));
    expect(loopNodes(REPEAT, 2)).toEqual(new Set(["m", "a", "c"]));
  });

  it("names a while's exit, never a repeat's condition, and nothing in a diagram without a decision", () => {
    expect(loopExits(WHILE)).toEqual([{ back: 2, own: new Set(["d", "b"]), exits: [3] }]);
    expect(loopExits(REPEAT)[0].exits).toEqual([]);
    expect(loopExits(BACKWARD)[0].exits).toEqual([]);
    expect(loopExits(doc([["a", "action"], ["b", "action"]], [flow("a", "b"), flow("b", "a")]))).toEqual([]);
  });

  it("hints the layout to put what follows a while after its body", () => {
    expect(exitHints(WHILE)).toEqual([{ from: "b", to: "n", kind: "flow" }]);
    expect(exitHints(REPEAT)).toEqual([]);
  });

  const box = (id: string, kind: string, x: number, y: number, w = 60, h = 40) => ({ node: node(id, kind), x, y, w, h }) as never;
  const d = box("d", "decision", 80, 0, 60, 20);
  const b = box("b", "action", 80, 60);
  const n = box("n", "action", 80, 160);
  const elk = () => new Map([
    [1, { points: [{ x: 110, y: 20 }, { x: 110, y: 60 }] }],
    [2, { points: [{ x: 110, y: 60 }, { x: 110, y: 20 }] }],
    [3, { points: [{ x: 140, y: 10 }, { x: 145, y: 10 }, { x: 145, y: 160 }] }],
  ]);
  const x = 80 - BACK_GAP;
  const exit = [{ x: 80, y: 10 }, { x, y: 10 }, { x, y: 160 - JOIN_GAP }, { x: 110, y: 160 - JOIN_GAP }, { x: 110, y: 160 }];

  it("routes a while's exit from its decision's left corner down the left into the top of what follows", () => {
    const routes = elk();
    exitRoutes(WHILE, [d, b, n], routes);
    expect(routes.get(3)?.points).toEqual(exit);
    expect(routes.get(3)?.label).toEqual({ x: 80 - 4 - 14, y: 6, w: 14, h: 14 });
  });

  it("keeps an exit's route when the left would cross a node", () => {
    const routes = elk();
    exitRoutes(WHILE, [d, b, n, box("w", "action", 40, 80, 30, 10)], routes);
    expect(routes.get(3)).toEqual(elk().get(3));
  });

  it("sends the exit down the left and the way back up the right", () => {
    const routes = elk();
    loopRoutes(WHILE, [d, b, n], routes);
    expect(routes.get(3)?.points).toEqual(exit);
    expect(routes.get(2)?.points.at(-1)).toEqual({ x: 140, y: 10 });
  });

  it("keeps a loop's exits as drawn when its way back then finds no side, and sends the way back left", () => {
    // r straddles the loop's right edge (x 140): room made beside the loop (PUML-152) stretches it, never clears it
    const routes = elk();
    loopRoutes(WHILE, [d, b, n, box("r", "action", 130, 30, 60, 20)], routes);
    expect(routes.get(3)).toEqual(elk().get(3));
    expect(routes.get(2)?.points.at(-1)).toEqual({ x: 80, y: 10 });
  });
});

describe("wayBack", () => {
  const nested = doc(
    [box("c", { kind: "container" }), box("a", { parent: "c" }), box("b", { parent: "c" }), box("x"), box("y")],
    [],
  );
  it("takes a flow edge into an earlier node inside one container (PUML-138)", () => {
    expect(wayBack(nested, edge("b", "a", { kind: "flow" }))).toBe(true);
  });
  it("leaves a forward edge, a self-loop, a non-flow edge and a top-level way back to ELK", () => {
    expect(wayBack(nested, edge("a", "b", { kind: "flow" }))).toBe(false);
    expect(wayBack(nested, edge("b", "b", { kind: "flow" }))).toBe(false);
    expect(wayBack(nested, edge("b", "a"))).toBe(false);
    expect(wayBack(nested, edge("y", "x", { kind: "flow" }))).toBe(false);
    expect(wayBack(nested, edge("y", "a", { kind: "flow" }))).toBe(false);
  });
});

describe("toElk with a partition laid out already (PUML-139)", () => {
  it("lays the partition out as a box of its size, its ports where the inner nodes lie", () => {
    const ir = doc([box("a"), box("p", { kind: "container", classifier: "partition" })], [edge("a", "p", { kind: "flow" })]);
    const { root } = toElk(ir, { boxes: new Map([["p", { w: 300, h: 200, ports: [{ id: "p:in", x: 120, y: 0 }] }]]), ends: new Map([[0, { to: "p:in" }]]) });
    const find = (n: ElkNode): ElkNode | undefined => (n.id === "p" ? n : (n.children ?? []).map(find).find(Boolean));
    const p = find(root)!;
    expect([p.width, p.height]).toEqual([300, 200]);
    expect(p.ports).toEqual([{ id: "p:in", x: 120, y: 0, width: 0, height: 0 }]);
    const edges: ElkExtendedEdge[] = [];
    const walk = (n: ElkNode) => (edges.push(...((n.edges ?? []) as ElkExtendedEdge[])), (n.children ?? []).forEach(walk));
    walk(root);
    expect(edges.find((e) => e.id === "e0")!.targets).toEqual(["p:in"]);
  });
});

describe("flowLayout", () => {
  const partitioned = doc(
    [
      { id: "s", kind: "start", label: "" },
      { id: "p", kind: "container", label: "P", classifier: "partition" },
      box("a", { kind: "action", parent: "p" }),
      box("b", { kind: "action", parent: "p" }),
      { id: "e", kind: "end", label: "" },
    ],
    [edge("s", "a", { kind: "flow" }), edge("a", "b", { kind: "flow" }), edge("b", "e", { kind: "flow" })],
  );
  it("places a partition's nodes inside its box and every edge (PUML-139)", async () => {
    const { placed, routes } = await flowLayout(partitioned);
    const at = (id: string) => placed.find((q) => q.node.id === id)!;
    const p = at("p");
    for (const id of ["a", "b"]) {
      const q = at(id);
      expect(q.x).toBeGreaterThanOrEqual(p.x);
      expect(q.y).toBeGreaterThan(p.y);
      expect(q.x + q.w).toBeLessThanOrEqual(p.x + p.w);
      expect(q.y + q.h).toBeLessThanOrEqual(p.y + p.h);
    }
    expect([...routes.keys()].sort()).toEqual([0, 1, 2]);
    // the edge into the partition ends on its node's top, the edge out of it starts on its node's bottom
    expect(routes.get(0)!.points.at(-1)!.y).toBe(at("a").y);
    expect(routes.get(2)!.points[0].y).toBe(at("b").y + at("b").h);
    // children before their container
    expect(placed.findIndex((q) => q.node.id === "a")).toBeLessThan(placed.findIndex((q) => q.node.id === "p"));
  });
  it("lays a drawing with no partition out as one level", async () => {
    const flat = doc([box("a", { kind: "action" }), box("b", { kind: "action" })], [edge("a", "b", { kind: "flow" })]);
    const { placed, routes } = await flowLayout(flat);
    expect(placed).toHaveLength(2);
    expect(routes.size).toBe(1);
  });
});

describe("borderPiece", () => {
  const at = (id: string, x: number, y: number, w = 40, h = 20) => ({ node: { id, kind: "action", label: id } as IrNode, x, y, w, h });
  const bounds = { left: 0, right: 100, top: 0, bottom: 200 };
  it("goes straight down from a node with nothing below it", () => {
    expect(borderPiece([at("a", 30, 150)], [], "a", true, bounds)).toEqual([{ x: 50, y: 170 }, { x: 50, y: 200 }]);
  });
  it("leaves by the left side when the straight piece crosses a node below (PUML-147)", () => {
    expect(borderPiece([at("a", 30, 50), at("b", 30, 120)], [], "a", true, bounds)).toEqual([
      { x: 30, y: 60 },
      { x: -BACK_GAP, y: 60 },
      { x: -BACK_GAP, y: 200 },
    ]);
  });
  it("takes the right side when the left one is blocked too, and comes in from the top the same way", () => {
    const blocked = [at("a", 30, 50), at("b", 30, 120), at("c", -40, 40, 30, 40)];
    expect(borderPiece(blocked, [], "a", true, bounds)[1]).toEqual({ x: 100 + BACK_GAP, y: 60 });
    expect(borderPiece([at("a", 30, 120), at("b", 30, 50)], [], "a", false, bounds)).toEqual([
      { x: -BACK_GAP, y: 0 },
      { x: -BACK_GAP, y: 130 },
      { x: 30, y: 130 },
    ]);
  });
});

describe("branchCorners", () => {
  const dec = (id: string, extra: Partial<IrNode> = {}): IrNode => ({ id, kind: "decision", label: `${id}?`, ...extra });
  const act = (id: string): IrNode => ({ id, kind: "action", label: id });
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  it("sends an if's first branch to the left corner and its last to the right (PUML-148)", () => {
    expect(branchCorners(doc([dec("d"), act("a"), act("b")], [flow("d", "a"), flow("d", "b")]))).toEqual(new Map([[0, "west"], [1, "east"]]));
  });
  it("keeps an if with no else on its axis: the empty branch takes the right corner, the other the bottom", () => {
    const ir = doc([dec("d"), act("a"), dec("m", { classifier: "merge" })], [flow("d", "a"), flow("d", "m"), flow("a", "m")]);
    expect(branchCorners(ir)).toEqual(new Map([[1, "east"]]));
  });
  it("leaves a switch's middle branches at the bottom", () => {
    const ir = doc([dec("d"), act("a"), act("b"), act("c")], [flow("d", "a"), flow("d", "b"), flow("d", "c")]);
    expect(branchCorners(ir)).toEqual(new Map([[0, "west"], [2, "east"]]));
  });
  it("leaves a loop's decision, a decision with a break and an elseif row to their own rules", () => {
    // a while: the way back comes into the decision
    expect(branchCorners(doc([dec("w"), act("a"), act("b")], [flow("w", "a"), flow("w", "b"), flow("a", "w")])).size).toBe(0);
    // a repeat with backward: a branch leads straight to the way back's source
    expect(branchCorners(doc([act("s"), dec("r"), act("k"), act("g")], [flow("s", "r"), flow("r", "k"), flow("r", "g"), flow("k", "s")])).size).toBe(0);
    // a break: an if inside a while whose branch leaves the loop
    const brk = doc([act("s"), dec("w"), dec("i"), act("a"), act("z")], [flow("s", "w"), flow("w", "i"), flow("i", "a"), flow("a", "w"), flow("i", "z"), flow("w", "z")]);
    expect(branchCorners(brk).has(2)).toBe(false);
    expect(branchCorners(brk).has(4)).toBe(false);
    // a row: the decision has a mate beside it
    expect(branchCorners(doc([dec("x"), dec("y", { beside: "x" }), act("a"), act("b")], [flow("x", "a"), flow("x", "y"), flow("y", "b")])).size).toBe(0);
    // a single branch
    expect(branchCorners(doc([dec("d"), act("a")], [flow("d", "a")])).size).toBe(0);
  });
});

describe("onAxis", () => {
  // an if at x 200..300 (axis 250), its branches a (left) and b (right), their merge m under b, then z after it
  const d: IrNode = { id: "d", kind: "decision", label: "d?" };
  const a: IrNode = { id: "a", kind: "action", label: "a" };
  const b: IrNode = { id: "b", kind: "action", label: "b" };
  const m: IrNode = { id: "m", kind: "decision", label: "", classifier: "merge" };
  const z: IrNode = { id: "z", kind: "action", label: "z" };
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const ir = doc([d, a, b, m, z], [flow("d", "a"), flow("d", "b"), flow("a", "m"), flow("b", "m"), flow("m", "z")]);
  const scene = () => {
    const placed = [at(d, 200, 0, 100, 40), at(a, 50, 100, 100, 40), at(b, 350, 100, 100, 40), at(m, 390, 200, 20, 20), at(z, 350, 260, 100, 40)];
    const routes = new Map([
      [0, { points: [{ x: 200, y: 20 }, { x: 100, y: 20 }, { x: 100, y: 100 }] }],
      [1, { points: [{ x: 300, y: 20 }, { x: 400, y: 20 }, { x: 400, y: 100 }] }],
      [2, { points: [{ x: 100, y: 140 }, { x: 100, y: 170 }, { x: 400, y: 170 }, { x: 400, y: 200 }] }],
      [3, { points: [{ x: 400, y: 140 }, { x: 400, y: 200 }] }],
      [4, { points: [{ x: 400, y: 220 }, { x: 400, y: 260 }] }],
    ]);
    return { placed, routes };
  };
  it("moves an if's merge and what follows it under the decision, the routes along with them (PUML-149)", () => {
    const { placed, routes } = scene();
    onAxis(ir, placed, routes);
    const x = (id: string) => placed.find((p) => p.node.id === id)!;
    expect(x("m").x + x("m").w / 2).toBe(250);
    expect(x("z").x + x("z").w / 2).toBe(250);
    expect(routes.get(4)!.points).toEqual([{ x: 250, y: 220 }, { x: 250, y: 260 }]);
    // a branch ending level then down moves its last level piece's end; a straight one takes a jog half way
    expect(routes.get(2)!.points).toEqual([{ x: 100, y: 140 }, { x: 100, y: 170 }, { x: 250, y: 170 }, { x: 250, y: 200 }]);
    expect(routes.get(3)!.points).toEqual([{ x: 400, y: 140 }, { x: 400, y: 170 }, { x: 250, y: 170 }, { x: 250, y: 200 }]);
  });
  it("leaves the chain where it was when a moved box would overlap a node", () => {
    const { placed, routes } = scene();
    const o: IrNode = { id: "o", kind: "action", label: "o" };
    const withO = doc([...ir.nodes, o], ir.edges);
    placed.push(at(o, 200, 265, 100, 30));
    const before = JSON.stringify([placed, [...routes]]);
    onAxis(withO, placed, routes);
    expect(JSON.stringify([placed, [...routes]])).toBe(before);
  });
  it("moves what follows a loop's exit under the loop's decision, and leaves an elseif row alone", () => {
    const w: IrNode = { id: "w", kind: "decision", label: "w?" };
    const loop = doc([w, a, z], [flow("w", "a"), flow("a", "w"), flow("w", "z")]);
    const placed = [at(w, 200, 0, 100, 40), at(a, 200, 100, 100, 40), at(z, 400, 200, 100, 40)];
    const routes = new Map([
      [0, { points: [{ x: 250, y: 40 }, { x: 250, y: 100 }] }],
      [1, { points: [{ x: 300, y: 120 }, { x: 330, y: 120 }, { x: 330, y: 20 }, { x: 300, y: 20 }] }],
      [2, { points: [{ x: 200, y: 20 }, { x: 170, y: 20 }, { x: 170, y: 170 }, { x: 450, y: 170 }, { x: 450, y: 200 }] }],
    ]);
    onAxis(loop, placed, routes);
    expect(placed[2].x).toBe(200);
    expect(routes.get(2)!.points.at(-1)).toEqual({ x: 250, y: 200 });
    const row = doc([d, { ...b, kind: "decision", beside: "d" }, a, m], [flow("d", "a"), flow("d", "b"), flow("b", "m"), flow("a", "m")]);
    const p2 = [at(d, 200, 0, 100, 40), at({ ...b, kind: "decision", beside: "d" }, 350, 0, 100, 40), at(a, 50, 100, 100, 40), at(m, 390, 200, 20, 20)];
    onAxis(row, p2, new Map());
    expect(p2[3].x).toBe(390);
  });
});

describe("spanBars", () => {
  // a fork bar 120 px wide at x 140..260, y 100; branches a, b, c centred at 100, 200, 300 below it; their join at y 300
  const f: IrNode = { id: "f", kind: "bar", label: "", classifier: "fork" };
  const j: IrNode = { id: "j", kind: "bar", label: "", classifier: "join" };
  const s0: IrNode = { id: "s", kind: "action", label: "s" };
  const [a, b, c] = ["a", "b", "c"].map((id): IrNode => ({ id, kind: "action", label: id }));
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const ir = doc([s0, f, a, b, c, j], [flow("s", "f"), flow("f", "a"), flow("f", "b"), flow("f", "c"), flow("a", "j"), flow("b", "j"), flow("c", "j")]);
  const scene = () => {
    const placed = [at(s0, 170, 20, 60, 40), at(f, 140, 100, 120, 6), at(a, 70, 160, 60, 40), at(b, 170, 160, 60, 40), at(c, 270, 160, 60, 40), at(j, 140, 280, 120, 6)];
    const routes = new Map([
      [0, { points: [{ x: 200, y: 60 }, { x: 200, y: 100 }] }],
      [1, { points: [{ x: 160, y: 106 }, { x: 160, y: 130 }, { x: 100, y: 130 }, { x: 100, y: 160 }] }],
      [2, { points: [{ x: 200, y: 106 }, { x: 200, y: 160 }] }],
      [3, { points: [{ x: 240, y: 106 }, { x: 240, y: 130 }, { x: 300, y: 130 }, { x: 300, y: 160 }] }],
      [4, { points: [{ x: 100, y: 200 }, { x: 100, y: 250 }, { x: 160, y: 250 }, { x: 160, y: 280 }] }],
      [5, { points: [{ x: 200, y: 200 }, { x: 200, y: 280 }] }],
      [6, { points: [{ x: 300, y: 200 }, { x: 300, y: 250 }, { x: 240, y: 250 }, { x: 240, y: 280 }] }],
    ]);
    return { placed, routes };
  };
  it("widens a fork and its join across their branches, each branch one straight piece at its node's centre (PUML-150)", () => {
    const { placed, routes } = scene();
    spanBars(ir, placed, routes);
    for (const bar of [placed[1], placed[5]]) expect([bar.x, bar.x + bar.w]).toEqual([88, 312]);
    expect(routes.get(1)!.points).toEqual([{ x: 100, y: 106 }, { x: 100, y: 160 }]);
    expect(routes.get(3)!.points).toEqual([{ x: 300, y: 106 }, { x: 300, y: 160 }]);
    expect(routes.get(4)!.points).toEqual([{ x: 100, y: 200 }, { x: 100, y: 280 }]);
    expect(routes.get(6)!.points).toEqual([{ x: 300, y: 200 }, { x: 300, y: 280 }]);
    // the one route into the fork keeps its way
    expect(routes.get(0)!.points).toEqual([{ x: 200, y: 60 }, { x: 200, y: 100 }]);
  });
  it("ends a split and its join at their outer branches, where a fork overhangs them (PUML-167)", () => {
    const { placed, routes } = scene();
    const [sf, sj] = [{ ...f, classifier: "split" }, { ...j, classifier: "split" }];
    const split = doc(ir.nodes.map((n) => (n.id === "f" ? sf : n.id === "j" ? sj : n)), ir.edges);
    placed[1] = at(sf, 140, 100, 120, 2);
    placed[5] = at(sj, 140, 280, 120, 2);
    spanBars(split, placed, routes);
    for (const bar of [placed[1], placed[5]]) expect([bar.x, bar.x + bar.w]).toEqual([100, 300]);
    expect(routes.get(1)!.points).toEqual([{ x: 100, y: 102 }, { x: 100, y: 160 }]);
  });
  it("keeps a decision's branch that leaves a corner on its own route, the bar reaching its end", () => {
    const { placed, routes } = scene();
    const dc: IrNode = { ...c, kind: "decision" };
    const withD = doc(ir.nodes.map((n) => (n.id === "c" ? dc : n)), ir.edges);
    placed[4] = at(dc, 270, 160, 60, 40);
    // out of its left corner, as a loop's exit (19's ¿Más? 'no')
    routes.set(6, { points: [{ x: 270, y: 180 }, { x: 240, y: 180 }, { x: 240, y: 280 }] });
    const exit = routes.get(6)!;
    spanBars(withD, placed, routes);
    expect(routes.get(6)).toBe(exit);
    expect([placed[5].x, placed[5].x + placed[5].w]).toEqual([88, 252]);
    expect(routes.get(4)!.points).toEqual([{ x: 100, y: 200 }, { x: 100, y: 280 }]);
  });
  it("drops a decision's branch that leaves its bottom vertex straight into the join, the bar spanning it (PUML-163)", () => {
    // as 19's ¿Fallo? 'no': out of the bottom vertex, then a jog onto the join
    const { placed, routes } = scene();
    const dc: IrNode = { ...c, kind: "decision" };
    placed[4] = at(dc, 270, 160, 60, 40);
    spanBars(doc(ir.nodes.map((n) => (n.id === "c" ? dc : n)), ir.edges), placed, routes);
    expect(routes.get(6)!.points).toEqual([{ x: 300, y: 200 }, { x: 300, y: 280 }]);
    expect([placed[5].x, placed[5].x + placed[5].w]).toEqual([88, 312]);
  });
  it("drops a fork's branch straight onto a decision's top vertex", () => {
    const { placed, routes } = scene();
    const da: IrNode = { ...a, kind: "decision" };
    placed[2] = at(da, 70, 160, 60, 40);
    spanBars(doc(ir.nodes.map((n) => (n.id === "a" ? da : n)), ir.edges), placed, routes);
    expect(routes.get(1)!.points).toEqual([{ x: 100, y: 106 }, { x: 100, y: 160 }]);
  });
  it("leaves a bar as it was when widening it would overlap a node", () => {
    const { placed, routes } = scene();
    const o: IrNode = { id: "o", kind: "action", label: "o" };
    placed.push(at(o, 290, 95, 40, 20));
    const before = JSON.stringify([placed[1], routes.get(1), routes.get(3)]);
    spanBars(doc([...ir.nodes, o], ir.edges), placed, routes);
    expect(JSON.stringify([placed[1], routes.get(1), routes.get(3)])).toBe(before);
  });
  it("drops the route into a fork straight from its node when the bar already reaches it (PUML-156)", () => {
    const { placed, routes } = scene();
    placed[0] = at(s0, 120, 20, 60, 40);
    routes.set(0, { points: [{ x: 150, y: 60 }, { x: 150, y: 80 }, { x: 200, y: 80 }, { x: 200, y: 100 }] });
    spanBars(ir, placed, routes);
    expect(routes.get(0)!.points).toEqual([{ x: 150, y: 60 }, { x: 150, y: 100 }]);
    expect([placed[1].x, placed[1].x + placed[1].w]).toEqual([88, 312]);
  });
  it("spans the bar to where a straightened route lands now, not where it landed (PUML-156, w2:pC)", () => {
    // the route in landed at x 60, left of every branch; straightened at its node's centre 150 the bar needs no overhang
    const { placed, routes } = scene();
    placed[0] = at(s0, 120, 20, 60, 40);
    routes.set(0, { points: [{ x: 150, y: 60 }, { x: 150, y: 80 }, { x: 60, y: 80 }, { x: 60, y: 100 }] });
    spanBars(ir, placed, routes);
    expect(routes.get(0)!.points).toEqual([{ x: 150, y: 60 }, { x: 150, y: 100 }]);
    expect([placed[1].x, placed[1].x + placed[1].w]).toEqual([88, 312]);
  });
  it("keeps the route into a fork, and the bar its width, when its node stands beyond the bar (PUML-156)", () => {
    const { placed, routes } = scene();
    placed[0] = at(s0, 400, 20, 60, 40);
    const into = { points: [{ x: 430, y: 60 }, { x: 430, y: 80 }, { x: 200, y: 80 }, { x: 200, y: 100 }] };
    routes.set(0, into);
    spanBars(ir, placed, routes);
    expect(routes.get(0)).toBe(into);
    expect([placed[1].x, placed[1].x + placed[1].w]).toEqual([88, 312]);
  });
  it("drops the route out of a join straight into its node when the bar already reaches it (PUML-156)", () => {
    const { placed, routes } = scene();
    const z: IrNode = { id: "z", kind: "action", label: "z" };
    const withZ = doc([...ir.nodes, z], [...ir.edges, flow("j", "z")]);
    placed.push(at(z, 120, 340, 60, 40));
    routes.set(7, { points: [{ x: 200, y: 286 }, { x: 200, y: 310 }, { x: 150, y: 310 }, { x: 150, y: 340 }] });
    spanBars(withZ, placed, routes);
    expect(routes.get(7)!.points).toEqual([{ x: 150, y: 286 }, { x: 150, y: 340 }]);
  });
});

describe("solid and portOf (PUML-153)", () => {
  const part: IrNode = { id: "p", kind: "container", label: "P", classifier: "partition" };
  const inside: IrNode = { id: "i", kind: "action", label: "i", parent: "p" };
  const act: IrNode = { id: "a", kind: "action", label: "a" };
  it("counts a container laid out as one box at its level, not one whose contents are placed with it", () => {
    expect(solid([at(part), at(act)]).map((q) => q.node.id)).toEqual(["p", "a"]);
    expect(solid([at(part), at(inside), at(act)]).map((q) => q.node.id)).toEqual(["i", "a"]);
  });
  it("gives where a route leaves such a box's bottom, else nothing", () => {
    const box = at(part, 0, 0, 100, 80);
    expect(portOf(box, { points: [{ x: 37, y: 80 }, { x: 37, y: 120 }] })).toBe(37);
    expect(portOf(box, { points: [{ x: 100, y: 40 }, { x: 140, y: 40 }] })).toBeUndefined();
    expect(portOf(at(act, 0, 0, 100, 80), { points: [{ x: 37, y: 80 }] })).toBeUndefined();
    expect(portOf(box, undefined)).toBeUndefined();
  });
});

describe("exitRoutes and loopBackRoutes round a partition laid out as one box (PUML-153)", () => {
  // a while: d at the top, its body the partition p (one box), the way back p>d, the exit d>m and a break p>m into
  // a merge m below
  const d: IrNode = { id: "d", kind: "decision", label: "d?" };
  const part: IrNode = { id: "p", kind: "container", label: "P", classifier: "partition" };
  const m: IrNode = { id: "m", kind: "decision", label: "", classifier: "merge" };
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  const ir = doc([d, part, m], [flow("d", "p", "sí"), flow("p", "d"), flow("d", "m", "no"), flow("p", "m")]);
  const scene = () => {
    const placed = [at(d, 100, 0, 100, 40), at(part, 50, 100, 200, 200), at(m, 140, 380, 20, 20)];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 100 }] }],
      [1, { points: [{ x: 170, y: 300 }, { x: 170, y: 320 }, { x: 270, y: 320 }, { x: 270, y: 60 }, { x: 160, y: 60 }, { x: 160, y: 40 }] }],
      [2, { points: [{ x: 190, y: 40 }, { x: 190, y: 60 }, { x: 290, y: 60 }, { x: 290, y: 360 }, { x: 150, y: 360 }, { x: 150, y: 380 }] }],
      [3, { points: [{ x: 80, y: 300 }, { x: 80, y: 360 }, { x: 150, y: 360 }, { x: 150, y: 380 }] }],
    ]);
    return { placed, routes };
  };
  it("takes the while's exit down the left, beside the break into the same merge", () => {
    const { placed, routes } = scene();
    loopRoutes(ir, placed, routes);
    const no = routes.get(2)!.points;
    expect(no[0]).toEqual({ x: 100, y: 20 });
    expect(Math.max(...no.slice(1, -2).map((q) => q.x))).toBeLessThan(50);
  });
  it("brings the way back from the box's port up the right into the decision's right corner", () => {
    const { placed, routes } = scene();
    loopRoutes(ir, placed, routes);
    const back = routes.get(1)!.points;
    expect(back[0]).toEqual({ x: 170, y: 300 });
    expect(back.at(-1)).toEqual({ x: 200, y: 20 });
    expect(back.at(-2)!.y).toBe(20);
  });
});

describe("a break out of its decision's bottom vertex (PUML-162)", () => {
  // a while w: its body a, the break test k (its 'sí' a break to the merge m after the loop, its 'no' to g, the
  // body's last node), g back up to w; w's 'no' to m
  const n = (id: string, kind: IrNode["kind"], extra: Partial<IrNode> = {}): IrNode => ({ id, kind, label: id, ...extra });
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  const [w, a, k, g, m] = [n("w", "decision"), n("a", "action"), n("k", "decision"), n("g", "action"), n("m", "decision", { classifier: "merge" })];
  const ir = doc([w, a, k, g, m], [flow("w", "a", "sí"), flow("a", "k"), flow("k", "m", "sí"), flow("k", "g", "no"), flow("g", "w"), flow("w", "m", "no")]);
  const scene = () => {
    const placed = [at(w, 100, 0, 100, 40), at(a, 110, 80, 80, 30), at(k, 100, 150, 100, 40), at(g, 110, 240, 80, 30), at(m, 140, 330, 20, 20)];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 80 }] }],
      [1, { points: [{ x: 150, y: 110 }, { x: 150, y: 150 }] }],
      [2, { points: [{ x: 100, y: 170 }, { x: 60, y: 170 }, { x: 60, y: 312 }, { x: 150, y: 312 }, { x: 150, y: 330 }] }],
      [3, { points: [{ x: 150, y: 190 }, { x: 150, y: 240 }] }],
      [4, { points: [{ x: 150, y: 270 }, { x: 150, y: 290 }, { x: 230, y: 290 }, { x: 230, y: 20 }, { x: 200, y: 20 }] }],
      [5, { points: [{ x: 100, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 312 }, { x: 150, y: 312 }, { x: 150, y: 330 }] }],
    ]);
    return { placed, routes };
  };
  it("counts a while's break as an exit even when its decision's other branch is the body's last node", () => {
    expect(loopExits(ir)[0].exits).toContain(2);
  });
  it("finds the breaks: exits from a decision other than the loop's own", () => {
    expect([...breaks(ir)]).toEqual([2]);
  });
  it("finds no break in a backward repeat, whose condition leads straight to the backward action", () => {
    const [t, d, b, z] = [n("t", "action"), n("d", "decision"), n("b", "action"), n("z", "action")];
    expect(breaks(doc([t, d, b, z], [flow("t", "d"), flow("d", "b", "sí"), flow("b", "t"), flow("d", "z", "no")])).size).toBe(0);
  });
  it("takes the other branch out of the right corner, half a BACK_GAP out, down half way, back and into its node", () => {
    expect(breakSide(at(k, 100, 150, 100, 40), at(g, 110, 260, 80, 30))).toEqual([
      { x: 200, y: 170 }, { x: 200 + BACK_GAP / 2, y: 170 }, { x: 200 + BACK_GAP / 2, y: 225 }, { x: 150, y: 225 }, { x: 150, y: 260 },
    ]);
  });
  it("runs the other branch's level piece at least 26 px below the decision, clear of the break's label (w2:pC on !104)", () => {
    // half way would be 215, a px under the label's box
    expect(breakSide(at(k, 100, 150, 100, 40), at(g, 110, 240, 80, 30))[2].y).toBe(216);
  });
  it("keeps room for the arrowhead: never closer than 12 px above the node", () => {
    expect(breakSide(at(k, 100, 150, 100, 40), at(g, 110, 220, 80, 30))[2].y).toBe(208);
  });
  it("draws the break from the bottom vertex, a short drop, then left, and its decision's other branch by breakSide", () => {
    const { placed, routes } = scene();
    exitRoutes(ir, placed, routes);
    const brk = routes.get(2)!.points;
    expect(brk.slice(0, 2)).toEqual([{ x: 150, y: 190 }, { x: 150, y: 198 }]);
    expect(brk[2].y).toBe(198);
    expect(brk[2].x).toBeLessThan(100);
    expect(routes.get(2)!.label).toBeDefined();
    expect(routes.get(3)!.points).toEqual(breakSide(placed[2], placed[3]));
  });
  it("keeps both as they were when the other branch would run into a node", () => {
    const o = n("o", "action");
    const { placed, routes } = scene();
    placed.push(at(o, 205, 195, 10, 10));
    const before = JSON.stringify([routes.get(2), routes.get(3)]);
    exitRoutes(doc([...ir.nodes, o], ir.edges), placed, routes);
    expect(JSON.stringify([routes.get(2), routes.get(3)])).toBe(before);
  });
  it("takes a break out of a partition's drawing from its bottom vertex, a short drop, then the left channel", () => {
    const q = at(k, 100, 0, 100, 40);
    const bounds = { left: 90, right: 210, top: 0, bottom: 120 };
    const placed = [q, at(g, 110, 80, 80, 30)];
    expect(borderPiece(placed, [], "k", true, bounds, true)).toEqual([{ x: 150, y: 40 }, { x: 150, y: 48 }, { x: 90 - BACK_GAP, y: 48 }, { x: 90 - BACK_GAP, y: 120 }]);
    // not a break: out of the side, as before
    expect(borderPiece(placed, [], "k", true, bounds)[0]).toEqual({ x: 100, y: 20 });
  });
});

describe("cornerLevel (PUML-164)", () => {
  // a decision d (x 100..200, its corners at y 20) and its branch into u below, out of a corner, level past u's
  // centre, down, and back in a jog
  const d: IrNode = { id: "d", kind: "decision", label: "d?" };
  const u: IrNode = { id: "u", kind: "action", label: "u" };
  const o: IrNode = { id: "o", kind: "action", label: "o" };
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const right = () => ({
    placed: [at(d, 100, 0, 100, 40), at(u, 230, 100, 60, 30)],
    routes: new Map([[0, { points: [{ x: 200, y: 20 }, { x: 280, y: 20 }, { x: 280, y: 70 }, { x: 260, y: 70 }, { x: 260, y: 100 }] }]]),
  });
  it("takes a branch out of the right corner level to its node's centre, then straight down", () => {
    const { placed, routes } = right();
    cornerLevel(doc([d, u], [flow("d", "u")]), placed, routes);
    expect(routes.get(0)!.points).toEqual([{ x: 200, y: 20 }, { x: 260, y: 20 }, { x: 260, y: 100 }]);
  });
  it("does the same out of the left corner", () => {
    const placed = [at(d, 100, 0, 100, 40), at(u, 10, 100, 60, 30)];
    const routes = new Map([[0, { points: [{ x: 100, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 70 }, { x: 40, y: 70 }, { x: 40, y: 100 }] }]]);
    cornerLevel(doc([d, u], [flow("d", "u")]), placed, routes);
    expect(routes.get(0)!.points).toEqual([{ x: 100, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 100 }]);
  });
  it("leaves a branch whose node's centre is not beyond its corner", () => {
    const placed = [at(d, 100, 0, 100, 40), at(u, 150, 100, 60, 30)];
    const before = { points: [{ x: 200, y: 20 }, { x: 220, y: 20 }, { x: 220, y: 70 }, { x: 180, y: 70 }, { x: 180, y: 100 }] };
    const routes = new Map([[0, before]]);
    cornerLevel(doc([d, u], [flow("d", "u")]), placed, routes);
    expect(routes.get(0)).toBe(before);
  });
  it("keeps the route when the new one would pass through a node", () => {
    const { placed, routes } = right();
    placed.push(at(o, 250, 40, 20, 20));
    const before = routes.get(0);
    cornerLevel(doc([d, u, o], [flow("d", "u")]), placed, routes);
    expect(routes.get(0)).toBe(before);
  });
  it("keeps the route when the new one would cross another route", () => {
    const { placed, routes } = right();
    routes.set(1, { points: [{ x: 240, y: 60 }, { x: 275, y: 60 }] });
    const before = routes.get(0);
    cornerLevel(doc([d, u, o], [flow("d", "u"), flow("o", "u")]), placed, routes);
    expect(routes.get(0)).toBe(before);
  });
});

describe("barAxis (PUML-165)", () => {
  // start s and p above a fork f (centre 200), its branches a and b, their join j, then q and the end e below; s, p,
  // q and e at x 100, off the bars' centre
  const n = (id: string, kind: IrNode["kind"]): IrNode => ({ id, kind, label: id });
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const [s0, p, f, a, b, j, q, e] = [n("s", "start"), n("p", "action"), n("f", "bar"), n("a", "action"), n("b", "action"), n("j", "bar"), n("q", "action"), n("e", "end")];
  const edges = [flow("s", "p"), flow("p", "f"), flow("f", "a"), flow("f", "b"), flow("a", "j"), flow("b", "j"), flow("j", "q"), flow("q", "e")];
  const scene = (top: IrNode = s0) => ({
    placed: [
      top.kind === "decision" ? at(top, 50, 0, 100, 40) : at(top, 90, 0, 20, 20), at(p, 70, 50, 60, 30), at(f, 100, 120, 200, 6), at(a, 100, 180, 60, 30),
      at(b, 240, 180, 60, 30), at(j, 100, 260, 200, 6), at(q, 70, 300, 60, 30), at(e, 90, 360, 20, 20),
    ],
    routes: new Map([
      [0, { points: [{ x: 100, y: top.kind === "decision" ? 40 : 20 }, { x: 100, y: 50 }] }],
      [1, { points: [{ x: 100, y: 80 }, { x: 100, y: 120 }] }],
      [2, { points: [{ x: 130, y: 126 }, { x: 130, y: 180 }] }],
      [3, { points: [{ x: 270, y: 126 }, { x: 270, y: 180 }] }],
      [4, { points: [{ x: 130, y: 210 }, { x: 130, y: 260 }] }],
      [5, { points: [{ x: 270, y: 210 }, { x: 270, y: 260 }] }],
      [6, { points: [{ x: 100, y: 266 }, { x: 100, y: 300 }] }],
      [7, { points: [{ x: 100, y: 330 }, { x: 100, y: 360 }] }],
    ]),
  });
  const centre = (placed: ReturnType<typeof scene>["placed"], id: string) => {
    const x = placed.find((v) => v.node.id === id)!;
    return x.x + x.w / 2;
  };
  it("brings a fork's way in and the chain above it, up to the start, under the bar's centre", () => {
    const { placed, routes } = scene();
    barAxis(doc([s0, p, f, a, b, j, q, e], edges), placed, routes);
    expect([centre(placed, "s"), centre(placed, "p")]).toEqual([200, 200]);
    expect(routes.get(1)!.points).toEqual([{ x: 200, y: 80 }, { x: 200, y: 120 }]);
    expect(routes.get(0)!.points).toEqual([{ x: 200, y: 20 }, { x: 200, y: 50 }]);
  });
  it("brings a join's way out and the chain below it, down to the end, under the bar's centre", () => {
    const { placed, routes } = scene();
    barAxis(doc([s0, p, f, a, b, j, q, e], edges), placed, routes);
    expect([centre(placed, "q"), centre(placed, "e")]).toEqual([200, 200]);
    expect(routes.get(6)!.points).toEqual([{ x: 200, y: 266 }, { x: 200, y: 300 }]);
  });
  it("stops the chain at a decision, the route from it taking a jog half way", () => {
    const k = n("k", "decision");
    const { placed, routes } = scene(k);
    barAxis(doc([k, p, f, a, b, j, q, e], [flow("k", "p"), ...edges.slice(1)]), placed, routes);
    expect(centre(placed, "k")).toBe(100);
    expect(centre(placed, "p")).toBe(200);
    expect(routes.get(0)!.points).toEqual([{ x: 100, y: 40 }, { x: 100, y: 45 }, { x: 200, y: 45 }, { x: 200, y: 50 }]);
  });
  it("leaves it all as it was when the route from beyond the chain meets it from the side (w2:pC on !107)", () => {
    const k = n("k", "decision");
    const { placed, routes } = scene(k);
    placed[0] = at(k, 0, 0, 60, 40);
    // out of k's bottom, down, then level into p's left side
    routes.set(0, { points: [{ x: 30, y: 40 }, { x: 30, y: 65 }, { x: 70, y: 65 }] });
    const before = routes.get(0);
    barAxis(doc([k, p, f, a, b, j, q, e], [flow("k", "p"), ...edges.slice(1)]), placed, routes);
    expect(centre(placed, "p")).toBe(100);
    expect(routes.get(0)).toBe(before);
  });
  it("leaves it all as it was when a moved box would overlap a node", () => {
    const o = n("o", "action");
    const { placed, routes } = scene();
    placed.push(at(o, 180, 50, 20, 20));
    barAxis(doc([s0, p, f, a, b, j, q, e, o], edges), placed, routes);
    expect(centre(placed, "p")).toBe(100);
  });
  it("leaves it all as it was when a new route would cross another", () => {
    const [z, w] = [n("z", "action"), n("w", "action")];
    const { placed, routes } = scene();
    placed.push(at(z, 330, 275, 20, 20), at(w, 0, 275, 20, 20));
    routes.set(8, { points: [{ x: 330, y: 285 }, { x: 20, y: 285 }] });
    barAxis(doc([s0, p, f, a, b, j, q, e, z, w], [...edges, flow("z", "w")]), placed, routes);
    expect(centre(placed, "q")).toBe(100);
  });
});

describe("forkMerge and mergeToMiddle (PUML-166)", () => {
  // a fork f (x 100..300), its branches a (centre 130) and b (centre 270) into the merge m, then q and the end e, all
  // under a
  const n = (id: string, kind: IrNode["kind"], extra: Partial<IrNode> = {}): IrNode => ({ id, kind, label: id, ...extra });
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const [f, a, b, m, q, e] = [n("f", "bar"), n("a", "action"), n("b", "action"), n("m", "decision", { classifier: "merge" }), n("q", "action"), n("e", "end")];
  const edges = [flow("f", "a"), flow("f", "b"), flow("a", "m"), flow("b", "m"), flow("m", "q"), flow("q", "e")];
  const scene = () => ({
    placed: [at(f, 100, 100, 200, 6), at(a, 100, 150, 60, 30), at(b, 240, 150, 60, 30), at(m, 120, 230, 20, 20), at(q, 100, 280, 60, 30), at(e, 120, 340, 20, 20)],
    routes: new Map([
      [0, { points: [{ x: 130, y: 106 }, { x: 130, y: 150 }] }],
      [1, { points: [{ x: 270, y: 106 }, { x: 270, y: 150 }] }],
      [2, { points: [{ x: 130, y: 180 }, { x: 130, y: 230 }] }],
      [3, { points: [{ x: 270, y: 180 }, { x: 270, y: 210 }, { x: 130, y: 210 }, { x: 130, y: 230 }] }],
      [4, { points: [{ x: 130, y: 250 }, { x: 130, y: 280 }] }],
      [5, { points: [{ x: 130, y: 310 }, { x: 130, y: 340 }] }],
    ]),
  });
  const centre = (placed: ReturnType<typeof scene>["placed"], id: string) => {
    const x = placed.find((v) => v.node.id === id)!;
    return x.x + x.w / 2;
  };
  it("brings a fork's end merge and the chain after it under the middle of the fork's branches", () => {
    const { placed, routes } = scene();
    forkMerge(doc([f, a, b, m, q, e], edges), placed, routes);
    expect(["m", "q", "e"].map((id) => centre(placed, id))).toEqual([200, 200, 200]);
    expect(routes.get(3)!.points).toEqual([{ x: 270, y: 180 }, { x: 270, y: 210 }, { x: 200, y: 210 }, { x: 200, y: 230 }]);
    expect(routes.get(2)!.points).toEqual([{ x: 130, y: 180 }, { x: 130, y: 205 }, { x: 200, y: 205 }, { x: 200, y: 230 }]);
  });
  it("leaves a merge with a way in from anything but the fork's branches", () => {
    const c = n("c", "action");
    const { placed, routes } = scene();
    placed.push(at(c, 0, 150, 40, 30));
    routes.set(6, { points: [{ x: 20, y: 180 }, { x: 20, y: 240 }, { x: 120, y: 240 }] });
    forkMerge(doc([f, a, b, m, q, e, c], [...edges, flow("c", "m")]), placed, routes);
    expect(centre(placed, "m")).toBe(130);
  });
  it("leaves it all as it was when a moved box would overlap a node", () => {
    const o = n("o", "action");
    const { placed, routes } = scene();
    placed.push(at(o, 190, 285, 20, 20));
    forkMerge(doc([f, a, b, m, q, e, o], edges), placed, routes);
    expect(["m", "q"].map((id) => centre(placed, id))).toEqual([130, 130]);
    expect(routes.get(3)!.points.at(-1)).toEqual({ x: 130, y: 230 });
  });
  it("leaves it all as it was when a moved route would cross another", () => {
    const [z, w] = [n("z", "action"), n("w", "action")];
    const { placed, routes } = scene();
    placed.push(at(z, 330, 260, 20, 10), at(w, 0, 260, 20, 10));
    routes.set(6, { points: [{ x: 330, y: 265 }, { x: 20, y: 265 }] });
    forkMerge(doc([f, a, b, m, q, e, z, w], [...edges, flow("z", "w")]), placed, routes);
    expect(centre(placed, "m")).toBe(130);
  });
  it("moves a merge and its chain by dx: the ways in reach it, the chain's way out to what stays jogs half way", () => {
    const { placed, routes } = scene();
    // the end stays: it has a second way in (from z), so the chain stops before it
    const z = n("z", "action");
    placed.push(at(z, 0, 340, 40, 20));
    routes.set(6, { points: [{ x: 40, y: 350 }, { x: 120, y: 350 }] });
    const ir = doc([f, a, b, m, q, e, z], [...edges, flow("z", "e")]);
    expect(mergeToMiddle(ir, placed, routes, placed[3], 70)).toBe(true);
    expect(["m", "q", "e"].map((id) => centre(placed, id))).toEqual([200, 200, 130]);
    expect(routes.get(5)!.points).toEqual([{ x: 200, y: 310 }, { x: 200, y: 325 }, { x: 130, y: 325 }, { x: 130, y: 340 }]);
  });
  it("moves nothing when the chain's way out leaves level, from the side (PUML-169, w2:pC on !108)", () => {
    const { placed, routes } = scene();
    // e has a second way in (from z), so the chain stops at q; q's way out to e leaves q's right side
    const z = n("z", "action");
    placed[5] = at(e, 280, 340, 20, 20);
    placed.push(at(z, 400, 340, 40, 20));
    routes.set(5, { points: [{ x: 160, y: 295 }, { x: 290, y: 295 }, { x: 290, y: 340 }] });
    routes.set(6, { points: [{ x: 400, y: 350 }, { x: 300, y: 350 }] });
    const before = new Map(routes);
    const ir = doc([f, a, b, m, q, e, z], [...edges, flow("z", "e")]);
    expect(mergeToMiddle(ir, placed, routes, placed[3], 70)).toBe(false);
    expect(["m", "q"].map((id) => centre(placed, id))).toEqual([130, 130]);
    for (const [i, r] of before) expect(routes.get(i)).toBe(r);
  });
  it("moves nothing when a way into the merge ends level, into its side corner (PUML-169)", () => {
    const { placed, routes } = scene();
    routes.set(3, { points: [{ x: 270, y: 180 }, { x: 270, y: 240 }, { x: 140, y: 240 }] });
    const before = new Map(routes);
    expect(mergeToMiddle(doc([f, a, b, m, q, e], edges), placed, routes, placed[3], 70)).toBe(false);
    expect(["m", "q", "e"].map((id) => centre(placed, id))).toEqual([130, 130, 130]);
    for (const [i, r] of before) expect(routes.get(i)).toBe(r);
  });
});

describe("barLanding (PUML-168)", () => {
  // s (x 400..460) above and right of a fork f (x 100..300, centre 200); its way down, level, and down onto the bar at
  // x 280; the fork's branches a and b below
  const n = (id: string, kind: IrNode["kind"]): IrNode => ({ id, kind, label: id });
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const [s0, f, a, b] = [n("s", "action"), n("f", "bar"), n("a", "action"), n("b", "action")];
  const edges = [flow("s", "f"), flow("f", "a"), flow("f", "b")];
  const scene = (land = 280) => ({
    placed: [at(s0, 400, 100, 60, 30), at(f, 100, 200, 200, 6), at(a, 100, 260, 60, 30), at(b, 240, 260, 60, 30)],
    routes: new Map([
      [0, { points: [{ x: 430, y: 130 }, { x: 430, y: 170 }, { x: land, y: 170 }, { x: land, y: 200 }] }],
      [1, { points: [{ x: 130, y: 206 }, { x: 130, y: 260 }] }],
      [2, { points: [{ x: 270, y: 206 }, { x: 270, y: 260 }] }],
    ]),
  });
  it("takes a fork's way in, level then down, on to the bar's centre", () => {
    const { placed, routes } = scene();
    barLanding(doc([s0, f, a, b], edges), placed, routes);
    expect(routes.get(0)!.points).toEqual([{ x: 430, y: 130 }, { x: 430, y: 170 }, { x: 200, y: 170 }, { x: 200, y: 200 }]);
    expect(placed[0].x).toBe(400);
  });
  it("leaves a way that already lands at the centre", () => {
    const { placed, routes } = scene(200);
    const way = routes.get(0);
    barLanding(doc([s0, f, a, b], edges), placed, routes);
    expect(routes.get(0)).toBe(way);
  });
  it("leaves a join's way out", () => {
    const [j, q] = [n("j", "bar"), n("q", "action")];
    const { placed, routes } = scene();
    placed.push(at(j, 100, 320, 200, 6), at(q, 400, 380, 60, 30));
    routes.set(3, { points: [{ x: 130, y: 290 }, { x: 130, y: 320 }] });
    routes.set(4, { points: [{ x: 270, y: 290 }, { x: 270, y: 320 }] });
    routes.set(5, { points: [{ x: 280, y: 326 }, { x: 280, y: 350 }, { x: 430, y: 350 }, { x: 430, y: 380 }] });
    const out = routes.get(5);
    barLanding(doc([s0, f, a, b, j, q], [...edges, flow("a", "j"), flow("b", "j"), flow("j", "q")]), placed, routes);
    expect(routes.get(5)).toBe(out);
  });
  it("leaves the way as it was when the longer level piece would pass through a node", () => {
    const o = n("o", "action");
    const { placed, routes } = scene();
    placed.push(at(o, 220, 160, 30, 20));
    const way = routes.get(0);
    barLanding(doc([s0, f, a, b, o], edges), placed, routes);
    expect(routes.get(0)).toBe(way);
  });
  it("leaves the way as it was when the longer level piece would cross another route", () => {
    const [z, w] = [n("z", "action"), n("w", "action")];
    const { placed, routes } = scene();
    placed.push(at(z, 230, 140, 20, 10), at(w, 230, 186, 20, 8));
    routes.set(3, { points: [{ x: 240, y: 150 }, { x: 240, y: 186 }] });
    const way = routes.get(0);
    barLanding(doc([s0, f, a, b, z, w], [...edges, flow("z", "w")]), placed, routes);
    expect(routes.get(0)).toBe(way);
  });
});

describe("widenToFork (PUML-170)", () => {
  // a fork f (x 100..300) to a (detached: no way on) and b; b alone into the join j (x 240..360), then the end e
  const n = (id: string, kind: IrNode["kind"], classifier?: string): IrNode => ({ id, kind, label: id, ...(classifier ? { classifier } : {}) });
  const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
  const [f, a, b, j, e] = [n("f", "bar", "fork"), n("a", "action"), n("b", "action"), n("j", "bar", "join"), n("e", "end")];
  const edges = [flow("f", "a"), flow("f", "b"), flow("b", "j"), flow("j", "e")];
  const scene = (land = 270) => ({
    placed: [at(f, 100, 100, 200, 6), at(a, 100, 150, 60, 30), at(b, 240, 150, 60, 30), at(j, 240, 240, 120, 6), at(e, 290, 290, 20, 20)],
    routes: new Map([
      [0, { points: [{ x: 130, y: 106 }, { x: 130, y: 150 }] }],
      [1, { points: [{ x: 270, y: 106 }, { x: 270, y: 150 }] }],
      [2, { points: [{ x: land, y: 180 }, { x: land, y: 240 }] }],
      [3, { points: [{ x: 300, y: 246 }, { x: 300, y: 290 }] }],
    ]),
  });
  const span = (p: { x: number; w: number }) => [p.x, p.x + p.w];
  it("draws a join one branch reaches as wide as its fork", () => {
    const { placed, routes } = scene();
    widenToFork(doc([f, a, b, j, e], edges), placed, routes, placed[3]);
    expect(span(placed[3])).toEqual([100, 300]);
  });
  it("leaves a join whose fork has no more ways out than the join has ways in", () => {
    const { placed, routes: all } = scene();
    // without f > a the edges shift down by one: so do their routes
    const routes = new Map([...all].filter(([i]) => i > 0).map(([i, r]) => [i - 1, r]));
    widenToFork(doc([f, a, b, j, e], edges.slice(1)), placed, routes, placed[3]);
    expect(span(placed[3])).toEqual([240, 360]);
  });
  it("stops the walk back at a node with two ways out, leaving the join", () => {
    const x = n("x", "action");
    const { placed, routes } = scene();
    placed.push(at(x, 400, 240, 40, 20));
    routes.set(4, { points: [{ x: 300, y: 165 }, { x: 420, y: 165 }, { x: 420, y: 240 }] });
    widenToFork(doc([f, a, b, j, e, x], [...edges, flow("b", "x")]), placed, routes, placed[3]);
    expect(span(placed[3])).toEqual([240, 360]);
  });
  it("leaves the join as it was when the widened bar would overlap a node", () => {
    const o = n("o", "action");
    const { placed, routes } = scene();
    placed.push(at(o, 150, 235, 20, 20));
    widenToFork(doc([f, a, b, j, e, o], edges), placed, routes, placed[3]);
    expect(span(placed[3])).toEqual([240, 360]);
  });
  it("leaves the join as it was when its way in would miss the widened bar", () => {
    const { placed, routes } = scene(330);
    widenToFork(doc([f, a, b, j, e], edges), placed, routes, placed[3]);
    expect(span(placed[3])).toEqual([240, 360]);
  });
  it("lets barAxis bring the widened join's way out and the end under its centre", () => {
    const { placed, routes } = scene();
    const ir = doc([f, a, b, j, e], edges);
    spanBars(ir, placed, routes);
    barAxis(ir, placed, routes);
    // spanBars first fits the fork to its branches (130, 270, BAR_PAD each side); the join takes that span
    expect(span(placed[0])).toEqual([118, 282]);
    expect(span(placed[3])).toEqual([118, 282]);
    expect(placed[4].x + placed[4].w / 2).toBe(200);
    expect(routes.get(3)!.points).toEqual([{ x: 200, y: 246 }, { x: 200, y: 290 }]);
  });
});

describe("backwardBeside (PUML-151)", () => {
  // repeat :t; :v; backward :b; repeat while (d) ... :g; laid out as ELK did: b beside g, below d
  const t: IrNode = { id: "t", kind: "action", label: "t" };
  const v: IrNode = { id: "v", kind: "action", label: "v" };
  const d: IrNode = { id: "d", kind: "decision", label: "d?" };
  const b: IrNode = { id: "b", kind: "action", label: "b" };
  const g: IrNode = { id: "g", kind: "action", label: "g" };
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  const ir = doc([t, v, d, b, g], [flow("t", "v"), flow("v", "d"), flow("d", "b", "sí"), flow("b", "t"), flow("d", "g", "no")]);
  const scene = () => {
    const placed = [at(t, 100, 0, 100, 40), at(v, 100, 80, 100, 40), at(d, 100, 160, 100, 40), at(b, 220, 260, 100, 40), at(g, 0, 260, 100, 40)];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 80 }] }],
      [1, { points: [{ x: 150, y: 120 }, { x: 150, y: 160 }] }],
      [2, { points: [{ x: 160, y: 200 }, { x: 160, y: 230 }, { x: 270, y: 230 }, { x: 270, y: 260 }] }],
      [3, { points: [{ x: 270, y: 300 }, { x: 270, y: 320 }, { x: 340, y: 320 }, { x: 340, y: 20 }, { x: 200, y: 20 }] }],
      [4, { points: [{ x: 140, y: 200 }, { x: 140, y: 230 }, { x: 50, y: 230 }, { x: 50, y: 260 }] }],
    ]);
    return { placed, routes };
  };
  it("moves the backward action right of the loop, half way between its top and its condition, on its way back", () => {
    const { placed, routes } = scene();
    backwardBeside(ir, placed, routes);
    const bp = placed[3];
    expect(bp.x).toBe(200 + BACK_GAP);
    expect(bp.y + bp.h / 2).toBe((20 + 180) / 2);
    const bx = bp.x + bp.w / 2;
    expect(routes.get(2)!.points).toEqual([{ x: 200, y: 180 }, { x: bx, y: 180 }, { x: bx, y: bp.y + bp.h }]);
    expect(routes.get(3)!.points).toEqual([{ x: bx, y: bp.y }, { x: bx, y: 20 }, { x: 200, y: 20 }]);
  });
  it("keeps a label on the way back, beside its first point", () => {
    const { placed, routes } = scene();
    const labelled = doc(ir.nodes, ir.edges.map((e) => (e.from === "b" ? { ...e, label: "otra vez" } : e)));
    backwardBeside(labelled, placed, routes);
    const bp = placed[3];
    // 8 characters of 7 px, 14 px high: the engine's edge-label metrics
    expect(routes.get(3)!.label).toEqual({ x: bp.x + bp.w / 2 + 4, y: bp.y - 4, w: 8 * 7, h: 14 });
  });
  it("leaves it where it was when its new place is taken", () => {
    const { placed, routes } = scene();
    const o: IrNode = { id: "o", kind: "action", label: "o" };
    placed.push(at(o, 230, 90, 60, 20));
    const before = JSON.stringify([placed[3], routes.get(2), routes.get(3)]);
    backwardBeside(doc([...ir.nodes, o], ir.edges), placed, routes);
    expect(JSON.stringify([placed[3], routes.get(2), routes.get(3)])).toBe(before);
  });
  it("leaves a while's one-action body alone: it goes back to its own decision", () => {
    const w = doc([d, b, g], [flow("d", "b", "sí"), flow("b", "d"), flow("d", "g", "no")]);
    const placed = [at(d, 100, 0, 100, 40), at(b, 100, 100, 100, 40), at(g, 0, 200, 100, 40)];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 100 }] }],
      [1, { points: [{ x: 150, y: 140 }, { x: 150, y: 160 }, { x: 220, y: 160 }, { x: 220, y: 20 }, { x: 200, y: 20 }] }],
    ]);
    const before = JSON.stringify([placed, [...routes]]);
    backwardBeside(w, placed, routes);
    expect(JSON.stringify([placed, [...routes]])).toBe(before);
  });
});

describe("onAxis with a repeat's backward action (PUML-151)", () => {
  it("counts the repeat's condition as a loop decision: its exit comes under it, dropping straight from the bottom vertex", () => {
    const t: IrNode = { id: "t", kind: "action", label: "t" };
    const d: IrNode = { id: "d", kind: "decision", label: "d?" };
    const b: IrNode = { id: "b", kind: "action", label: "b" };
    const g: IrNode = { id: "g", kind: "action", label: "g" };
    const flow = (from: string, to: string) => edge(from, to, { kind: "flow" });
    const ir = doc([t, d, b, g], [flow("t", "d"), flow("d", "b"), flow("b", "t"), flow("d", "g")]);
    const placed = [at(t, 100, 0, 100, 40), at(d, 100, 100, 100, 40), at(b, 260, 50, 100, 40), at(g, 0, 220, 100, 40)];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 100 }] }],
      [1, { points: [{ x: 200, y: 120 }, { x: 310, y: 120 }, { x: 310, y: 90 }] }],
      [2, { points: [{ x: 310, y: 50 }, { x: 310, y: 20 }, { x: 200, y: 20 }] }],
      [3, { points: [{ x: 140, y: 140 }, { x: 140, y: 180 }, { x: 50, y: 180 }, { x: 50, y: 220 }] }],
    ]);
    onAxis(ir, placed, routes);
    expect(placed[3].x + placed[3].w / 2).toBe(150);
    expect(routes.get(3)!.points).toEqual([{ x: 150, y: 140 }, { x: 150, y: 220 }]);
  });
});

describe("a loop beside another one (PUML-152)", () => {
  // two whiles side by side, as two fork branches: w1 (body a1) at x 0..100, w2 (body a2) beside it; w2's loop is
  // the shorter, so its way back is routed first (as ¿Fallo?'s in 19); w1's exit e1 is below everything
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  const node = (id: string, kind: "action" | "decision"): IrNode => ({ id, kind, label: id });
  const ir = doc(
    [node("w1", "decision"), node("a1", "action"), node("e1", "action"), node("w2", "decision"), node("a2", "action"), node("e2", "action")],
    [flow("w1", "a1", "sí"), flow("a1", "w1"), flow("w1", "e1", "no"), flow("w2", "a2", "sí"), flow("a2", "w2"), flow("w2", "e2", "no")],
  );
  const scene = (gap: number) => {
    const placed = [
      at(ir.nodes[0], 0, 0, 100, 40), at(ir.nodes[1], 0, 100, 100, 40), at(ir.nodes[2], 0, 300, 100, 40),
      at(ir.nodes[3], 100 + gap, 0, 100, 40), at(ir.nodes[4], 100 + gap, 60, 100, 40), at(ir.nodes[5], 100 + gap, 300, 100, 40),
    ];
    const cx = 150 + gap;
    const routes = new Map([
      [0, { points: [{ x: 50, y: 40 }, { x: 50, y: 100 }] }],
      [1, { points: [{ x: 50, y: 140 }, { x: 50, y: 160 }, { x: 60, y: 160 }, { x: 60, y: 40 }] }],
      [2, { points: [{ x: 40, y: 40 }, { x: 40, y: 300 }] }],
      [3, { points: [{ x: cx, y: 40 }, { x: cx, y: 60 }] }],
      [4, { points: [{ x: cx, y: 100 }, { x: cx, y: 110 }, { x: cx + 10, y: 110 }, { x: cx + 10, y: 40 }] }],
      [5, { points: [{ x: cx - 10, y: 40 }, { x: cx - 10, y: 300 }] }],
    ]);
    return { placed, routes };
  };
  it("routes each loop's way back up its own right, not outside its neighbour's channel", () => {
    const { placed, routes } = scene(100);
    loopRoutes(ir, placed, routes);
    expect(routes.get(1)!.points.at(-1)).toEqual({ x: 100, y: 20 });
    expect(Math.max(...routes.get(1)!.points.map((q) => q.x))).toBe(100 + BACK_GAP);
  });
  it("makes room right of a loop whose right is taken, moving what stands beyond it", () => {
    const { placed, routes } = scene(10);
    loopRoutes(ir, placed, routes);
    expect(routes.get(1)!.points.at(-1)).toEqual({ x: 100, y: 20 });
    expect(placed[3].x).toBeGreaterThanOrEqual(100 + 2 * BACK_GAP);
  });
  it("puts everything back when the room does not free the loop", () => {
    // a route from p far left to q far right runs level across the loop's height: no gutter clears it, on either side
    const { placed, routes } = scene(10);
    const [p, q] = [node("p", "action"), node("q", "action")];
    const crossed = doc([...ir.nodes, p, q], [...ir.edges, flow("p", "q")]);
    placed.push(at(p, -300, 60, 60, 40), at(q, 600, 60, 60, 40));
    routes.set(6, { points: [{ x: -240, y: 80 }, { x: 600, y: 80 }] });
    placed[3].label = { x: 120, y: 10, w: 20, h: 14 }; // a port's name on w2, put back too (PUML-155)
    const before = JSON.stringify(placed.map((r) => [r.node.id, r.x, r.w, r.label]));
    loopRoutes(crossed, placed, routes);
    expect(JSON.stringify(placed.map((r) => [r.node.id, r.x, r.w, r.label]))).toBe(before);
  });
  it("moves a port's name along with the node the gutter moves (PUML-155)", () => {
    const { placed, routes } = scene(10);
    placed[3].label = { x: 120, y: 10, w: 20, h: 14 };
    loopRoutes(ir, placed, routes);
    expect(placed[3].label!.x - placed[3].x).toBe(10);
  });
  it("lets only a bar or a container stretch over the gutter: an action across it refuses it (PUML-155)", () => {
    // an action r below both loops, straddling w1's right edge (x 100): a gutter would widen it
    const { placed, routes } = scene(10);
    const r = node("r", "action");
    const across = doc([...ir.nodes, r], ir.edges);
    placed.push(at(r, 60, 400, 80, 30));
    loopRoutes(across, placed, routes);
    expect([placed[3].x, placed[6].w]).toEqual([110, 80]);
    // a bar there stretches, and the gutter is made
    const { placed: placed2, routes: routes2 } = scene(10);
    const bar: IrNode = { id: "r", kind: "bar", label: "" };
    placed2.push(at(bar, 60, 400, 80, 6));
    loopRoutes(doc([...ir.nodes, bar], ir.edges), placed2, routes2);
    expect(placed2[3].x).toBeGreaterThanOrEqual(100 + 2 * BACK_GAP);
    expect(placed2[6].w).toBeGreaterThan(80);
  });
});

describe("onAxis with straight runs (PUML-154)", () => {
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  const node = (id: string, kind: "action" | "decision", extra: Partial<IrNode> = {}): IrNode => ({ id, kind, label: id, ...extra });
  const centre = (placed: ReturnType<typeof at>[], id: string) => {
    const p = placed.find((q) => q.node.id === id)!;
    return p.x + p.w / 2;
  };
  it("moves a node with one way in under the node before it, when that one has one way out", () => {
    // (a drawing with no decision is left as the layout drew it; k stands apart)
    const ir = doc([node("t", "action"), node("u", "action"), node("k", "decision")], [flow("t", "u")]);
    const placed = [at(ir.nodes[0], 100, 0, 100, 40), at(ir.nodes[1], 60, 100, 100, 40)];
    const routes = new Map([[0, { points: [{ x: 150, y: 40 }, { x: 150, y: 70 }, { x: 110, y: 70 }, { x: 110, y: 100 }] }]]);
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "u")).toBe(150);
    expect(routes.get(0)!.points.at(-1)).toEqual({ x: 150, y: 100 });
  });
  it("leaves a lone survivor to its decision (PUML-135)", () => {
    const ir = doc([node("t", "action"), node("u", "action", { under: "d" }), node("k", "decision")], [flow("t", "u")]);
    const placed = [at(ir.nodes[0], 100, 0, 100, 40), at(ir.nodes[1], 60, 100, 100, 40)];
    const routes = new Map([[0, { points: [{ x: 150, y: 40 }, { x: 150, y: 70 }, { x: 110, y: 70 }, { x: 110, y: 100 }] }]]);
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "u")).toBe(110);
  });
  // a while w (x 100..200) with its body a off to the right; its way back as the layout drew it runs up x 130,
  // through where a would go
  const loop = doc([node("w", "decision"), node("a", "action"), node("z", "action")], [flow("w", "a", "sí"), flow("a", "w"), flow("w", "z", "no")]);
  const loopScene = () => {
    const placed = [at(loop.nodes[0], 100, 0, 100, 40), at(loop.nodes[1], 160, 100, 100, 40), at(loop.nodes[2], 100, 300, 100, 40)];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 70 }, { x: 210, y: 70 }, { x: 210, y: 100 }] }],
      [1, { points: [{ x: 210, y: 140 }, { x: 210, y: 160 }, { x: 130, y: 160 }, { x: 130, y: 50 }, { x: 90, y: 50 }, { x: 90, y: 20 }, { x: 100, y: 20 }] }],
      [2, { points: [{ x: 150, y: 40 }, { x: 150, y: 300 }] }],
    ]);
    return { placed, routes };
  };
  it("moves a while's body under its decision before the loop rules, the way back they redraw not refusing it", () => {
    const { placed, routes } = loopScene();
    onAxis(loop, placed, routes, "runs");
    expect(centre(placed, "a")).toBe(150);
  });
  it("after the loop rules, a way back the body would cross still refuses the move", () => {
    const { placed, routes } = loopScene();
    onAxis(loop, placed, routes);
    expect(centre(placed, "a")).toBe(210);
  });
  it("moves what follows a break's test under it, its branch out of the loop being redrawn", () => {
    // repeat: t, then f? (break to x), then p, then q? (back to t, or on to z)
    const ir = doc(
      [node("t", "action"), node("f", "decision"), node("p", "action"), node("q", "decision"), node("z", "action"), node("x", "action")],
      [flow("t", "f"), flow("f", "x", "sí"), flow("f", "p", "no"), flow("p", "q"), flow("q", "t", "sí"), flow("q", "z", "no")],
    );
    const placed = [
      at(ir.nodes[0], 100, 0, 100, 40), at(ir.nodes[1], 100, 100, 100, 40), at(ir.nodes[2], 40, 200, 100, 40),
      at(ir.nodes[3], 100, 300, 100, 40), at(ir.nodes[4], 100, 400, 100, 40), at(ir.nodes[5], 300, 500, 100, 40),
    ];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 100 }] }],
      [1, { points: [{ x: 200, y: 120 }, { x: 350, y: 120 }, { x: 350, y: 500 }] }],
      [2, { points: [{ x: 150, y: 140 }, { x: 150, y: 170 }, { x: 90, y: 170 }, { x: 90, y: 200 }] }],
      [3, { points: [{ x: 90, y: 240 }, { x: 90, y: 270 }, { x: 150, y: 270 }, { x: 150, y: 300 }] }],
      [4, { points: [{ x: 200, y: 320 }, { x: 230, y: 320 }, { x: 230, y: 20 }, { x: 200, y: 20 }] }],
      [5, { points: [{ x: 150, y: 340 }, { x: 150, y: 400 }] }],
    ]);
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "p")).toBe(150);
  });
  // t, then the if d? with branches a (then c) and b, into the merge m
  const ifNodes = (): IrNode[] => [node("t", "action"), node("d", "decision"), node("a", "action"), node("c", "action"), node("b", "action"), { id: "m", kind: "decision", label: "", classifier: "merge" }];
  const ifEdges = [flow("t", "d"), flow("d", "a"), flow("d", "b"), flow("a", "c"), flow("c", "m"), flow("b", "m")];
  const ifScene = (tx: number) => {
    const ir = doc(ifNodes(), ifEdges);
    const placed = [
      at(ir.nodes[0], tx, 0, 100, 40), at(ir.nodes[1], 200, 100, 100, 40), at(ir.nodes[2], 50, 200, 100, 40),
      at(ir.nodes[3], 80, 300, 100, 40), at(ir.nodes[4], 350, 200, 100, 40), at(ir.nodes[5], 240, 400, 20, 20),
    ];
    const routes = new Map([
      [0, { points: [{ x: tx + 50, y: 40 }, { x: tx + 50, y: 70 }, { x: 250, y: 70 }, { x: 250, y: 100 }] }],
      [1, { points: [{ x: 200, y: 120 }, { x: 100, y: 120 }, { x: 100, y: 200 }] }],
      [2, { points: [{ x: 300, y: 120 }, { x: 400, y: 120 }, { x: 400, y: 200 }] }],
      [3, { points: [{ x: 100, y: 240 }, { x: 100, y: 270 }, { x: 130, y: 270 }, { x: 130, y: 300 }] }],
      [4, { points: [{ x: 130, y: 340 }, { x: 130, y: 410 }, { x: 240, y: 410 }] }],
      [5, { points: [{ x: 400, y: 240 }, { x: 400, y: 410 }, { x: 260, y: 410 }] }],
    ]);
    if (tx === 200) routes.set(0, { points: [{ x: 250, y: 40 }, { x: 250, y: 100 }] });
    return { ir, placed, routes };
  };
  it("never starts at an if's branch", () => {
    const { ir, placed, routes } = ifScene(200);
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "c")).toBe(130);
  });
  it("moves an if under a straight run as one block: decision, branches and merge, their routes along (PUML-158)", () => {
    const { ir, placed, routes } = ifScene(300);
    onAxis(ir, placed, routes, "runs");
    expect(["d", "a", "c", "b", "m"].map((id) => centre(placed, id))).toEqual([350, 200, 230, 500, 350]);
    expect(routes.get(1)!.points).toEqual([{ x: 300, y: 120 }, { x: 200, y: 120 }, { x: 200, y: 200 }]);
    expect(routes.get(0)!.points).toEqual([{ x: 350, y: 40 }, { x: 350, y: 100 }]);
  });
  it("leaves an if whose branch leads out of it (a break to x, reached from y too) where it is (PUML-158)", () => {
    const { ir, placed, routes } = ifScene(300);
    const [x, y] = [node("x", "action"), node("y", "action")];
    const broken = doc([...ir.nodes, x, y], [...ifEdges, flow("a", "x"), flow("y", "x")]);
    // laid out so the move would cross nothing: only the block's closure keeps it
    placed.push(at(x, 100, 500, 60, 40), at(y, 0, 450, 40, 20));
    routes.set(6, { points: [{ x: 60, y: 240 }, { x: 60, y: 480 }, { x: 130, y: 480 }, { x: 130, y: 500 }] });
    routes.set(7, { points: [{ x: 20, y: 470 }, { x: 20, y: 520 }, { x: 100, y: 520 }] });
    onAxis(broken, placed, routes, "runs");
    expect(centre(placed, "d")).toBe(250);
  });
  // o stands right of the block (b ends at 450), where b would land (450..550): 19's ¿Fallo? (PUML-158, PUML-161)
  const o = node("o", "action");
  const blocked = (extra: ReturnType<typeof at>[] = [], nodes: IrNode[] = []) => {
    const { ir, placed, routes } = ifScene(300);
    placed.push(at(o, 470, 200, 60, 40), ...extra);
    return { ir: doc([...ir.nodes, o, ...nodes], ifEdges), placed, routes };
  };
  it("makes room for an if its block's move would land on what stands right of it, then moves it (19's ¿A?, PUML-161)", () => {
    const { ir, placed, routes } = blocked();
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "d")).toBe(350);
    // the gutter opens at o: b's new right edge plus a way back's room (2 × BACK_GAP)
    expect(placed.find((p) => p.node.id === "o")!.x).toBe(550 + 2 * BACK_GAP);
  });
  it("leaves an if where it is when an action stands across the gutter (PUML-161)", () => {
    const q = node("q", "action");
    const { ir, placed, routes } = blocked([at(q, 440, 0, 60, 30)], [q]);
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "d")).toBe(250);
    expect(placed.find((p) => p.node.id === "o")!.x).toBe(470);
  });
  it("undoes the gutter when the move is still refused once it is made (PUML-161)", () => {
    // p, left of the gutter, sits where the merge would land
    const p = node("p", "action");
    const { ir, placed, routes } = blocked([at(p, 330, 405, 20, 10)], [p]);
    onAxis(ir, placed, routes, "runs");
    expect(centre(placed, "d")).toBe(250);
    expect(placed.find((q) => q.node.id === "o")!.x).toBe(470);
  });
});

describe("openGutter (PUML-152, PUML-161)", () => {
  const n = (id: string, kind: IrNode["kind"]): IrNode => ({ id, kind, label: id });
  const scene = () => [at(n("a", "action"), 0, 0, 80, 40), at(n("b", "action"), 100, 0, 80, 40, { x: 110, y: 5, w: 20, h: 14 }), at(n("bar", "bar"), 50, 60, 100, 6)];
  it("moves every node from x0 on right by gap, its label along, and stretches a bar across x0", () => {
    const placed = scene();
    expect(openGutter(placed, 100, 30)).toBeDefined();
    expect(placed.map((p) => [p.x, p.w])).toEqual([[0, 80], [130, 80], [50, 130]]);
    expect(placed[1].label!.x).toBe(140);
  });
  it("refuses, nothing moved, when an action stands across x0", () => {
    const placed = scene();
    expect(openGutter(placed, 60, 30)).toBeUndefined();
    expect(placed.map((p) => [p.x, p.w])).toEqual([[0, 80], [100, 80], [50, 100]]);
  });
  it("gives back what puts the nodes and labels as they were", () => {
    const placed = scene();
    const before = JSON.stringify(placed);
    openGutter(placed, 100, 30)!();
    expect(JSON.stringify(placed)).toBe(before);
  });
});

describe("onAxis with a partition as a while's body (PUML-159)", () => {
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  // a while w (x 100..200); its body the partition p, laid out on its own (a childless box here) at x 160..300, the
  // way in reaching its top at the port x 190 its insides line up with; then z after the loop
  const w: IrNode = { id: "w", kind: "decision", label: "w?" };
  const z: IrNode = { id: "z", kind: "action", label: "z" };
  const scene = (inside?: IrNode) => {
    const p = container("p");
    const ir = doc([w, p, z, ...(inside ? [inside] : [])], [flow("w", "p", "sí"), flow("p", "w"), flow("w", "z", "no")]);
    const placed = [at(w, 100, 0, 100, 40), at(p, 160, 100, 140, 120), at(z, 100, 300, 100, 40), ...(inside ? [at(inside, 270, 130, 25, 30)] : [])];
    const routes = new Map([
      [0, { points: [{ x: 150, y: 40 }, { x: 150, y: 70 }, { x: 190, y: 70 }, { x: 190, y: 100 }] }],
      [1, { points: [{ x: 230, y: 220 }, { x: 230, y: 240 }, { x: 320, y: 240 }, { x: 320, y: 20 }, { x: 200, y: 20 }] }],
      [2, { points: [{ x: 100, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 300 }] }],
    ]);
    return { ir, placed, routes };
  };
  it("moves the partition so that its port, not its centre, comes under the decision, the way in one straight piece", () => {
    const { ir, placed, routes } = scene();
    onAxis(ir, placed, routes, "runs");
    expect(placed[1].x).toBe(120);
    expect(routes.get(0)!.points).toEqual([{ x: 150, y: 40 }, { x: 150, y: 100 }]);
  });
  it("leaves a container that holds nodes in this level where it is (c clear of where it would go: only that rule keeps it)", () => {
    const { ir, placed, routes } = scene({ id: "c", kind: "action", label: "c", parent: "p" });
    onAxis(ir, placed, routes, "runs");
    expect(placed[1].x).toBe(160);
  });
});

describe("rowAxis (PUML-157)", () => {
  // an elseif row: d1 (x 0..100) then d2 beside it (x 140..240); d1's 'sí' a, d2's 'sí' b and its else c, all into m
  const flow = (from: string, to: string, label?: string) => edge(from, to, { kind: "flow", ...(label ? { label } : {}) });
  const node = (id: string, kind: "action" | "decision", extra: Partial<IrNode> = {}): IrNode => ({ id, kind, label: id, ...extra });
  const m: IrNode = { id: "m", kind: "decision", label: "", classifier: "merge" };
  const nodes = [node("d1", "decision"), node("d2", "decision", { beside: "d1" }), node("a", "action"), node("b", "action"), node("c", "action"), m];
  const edges = [flow("d1", "a", "sí"), flow("d1", "d2"), flow("d2", "b", "sí"), flow("d2", "c", "no"), flow("a", "m"), flow("b", "m"), flow("c", "m")];
  // held: m has a way in from z too, so it stays where it is (PUML-160)
  const scene = (extra: { nodes?: IrNode[]; at?: ReturnType<typeof at>[]; held?: boolean } = {}) => {
    const ir = extra.held ? doc([...nodes, node("z", "action"), ...(extra.nodes ?? [])], [...edges, flow("z", "m")]) : doc([...nodes, ...(extra.nodes ?? [])], edges);
    const placed = [
      at(ir.nodes[0], 0, 0, 100, 40), at(ir.nodes[1], 140, 0, 100, 40), at(ir.nodes[2], 10, 100, 60, 40),
      at(ir.nodes[3], 140, 100, 60, 40), at(ir.nodes[4], 210, 100, 80, 40), at(m, 135, 200, 20, 20), ...(extra.at ?? []),
    ];
    const routes = new Map([
      [0, { points: [{ x: 45, y: 40 }, { x: 45, y: 70 }, { x: 40, y: 70 }, { x: 40, y: 100 }] }],
      [1, { points: [{ x: 100, y: 20 }, { x: 140, y: 20 }] }],
      [2, { points: [{ x: 185, y: 40 }, { x: 185, y: 70 }, { x: 170, y: 70 }, { x: 170, y: 100 }] }],
      [3, { points: [{ x: 195, y: 40 }, { x: 195, y: 70 }, { x: 250, y: 70 }, { x: 250, y: 100 }] }],
      [4, { points: [{ x: 40, y: 140 }, { x: 40, y: 180 }, { x: 145, y: 180 }, { x: 145, y: 200 }] }],
      [5, { points: [{ x: 170, y: 140 }, { x: 170, y: 180 }, { x: 145, y: 180 }, { x: 145, y: 200 }] }],
      [6, { points: [{ x: 250, y: 140 }, { x: 250, y: 180 }, { x: 145, y: 180 }, { x: 145, y: 200 }] }],
    ]);
    return { ir, placed, routes };
  };
  it("drops each decision's 'sí' straight from its bottom vertex, its node moved under it, its way out along", () => {
    const { ir, placed, routes } = scene({ held: true });
    rowAxis(ir, placed, routes);
    expect(placed[2].x + placed[2].w / 2).toBe(50);
    expect(routes.get(0)!.points).toEqual([{ x: 50, y: 40 }, { x: 50, y: 100 }]);
    expect(placed[3].x + placed[3].w / 2).toBe(190);
    expect(routes.get(2)!.points).toEqual([{ x: 190, y: 40 }, { x: 190, y: 100 }]);
    expect(routes.get(4)!.points).toEqual([{ x: 50, y: 140 }, { x: 50, y: 180 }, { x: 145, y: 180 }, { x: 145, y: 200 }]);
  });
  it("moves a node further along the row right only as far as it must, ROW_GAP clear of the one moved", () => {
    const { ir, placed, routes } = scene();
    rowAxis(ir, placed, routes);
    expect(placed[4].x).toBe(placed[3].x + placed[3].w + 12);
  });
  it("takes the row's last decision's else out of its right corner, level, then down, its label on the line", () => {
    const { ir, placed, routes } = scene();
    routes.set(3, { ...routes.get(3)!, label: { x: 200, y: 50, w: 14, h: 14 } });
    rowAxis(ir, placed, routes);
    const cx = placed[4].x + placed[4].w / 2;
    expect(routes.get(3)!.points).toEqual([{ x: 240, y: 20 }, { x: cx, y: 20 }, { x: cx, y: 100 }]);
    // as the other corner labels: just above the level piece, beside the corner (w2:p23 on !99)
    expect(routes.get(3)!.label).toMatchObject({ x: 244, y: 16 });
  });
  it("keeps the end of a way out that ran straight down into the next node, with a jog half way", () => {
    const { ir, placed, routes } = scene({ held: true });
    routes.set(4, { points: [{ x: 40, y: 140 }, { x: 40, y: 200 }] });
    placed[5].x = 30; // m under a: a's way into it straight down
    rowAxis(ir, placed, routes);
    expect(routes.get(4)!.points).toEqual([{ x: 50, y: 140 }, { x: 50, y: 170 }, { x: 40, y: 170 }, { x: 40, y: 200 }]);
  });
  it("puts everything back when a moved box would overlap a node", () => {
    // o stands between b and c: b moved under d2 would run into it
    const o = node("o", "action");
    const { ir, placed, routes } = scene({ nodes: [o] });
    placed.push(at(o, 202, 100, 6, 40));
    const before = JSON.stringify([placed.map((p) => p.x), [...routes]]);
    rowAxis(ir, placed, routes);
    expect(JSON.stringify([placed.map((p) => p.x), [...routes]])).toBe(before);
  });
  it("brings the merge the row meets at under the middle of the row's branches, their level pieces reaching it (PUML-160)", () => {
    const { ir, placed, routes } = scene();
    rowAxis(ir, placed, routes);
    // a's centre 50, c's 272 once the row is drawn: the middle 161
    expect(placed[5].x + placed[5].w / 2).toBe(161);
    expect(routes.get(4)!.points).toEqual([{ x: 50, y: 140 }, { x: 50, y: 180 }, { x: 161, y: 180 }, { x: 161, y: 200 }]);
    expect(routes.get(6)!.points.at(-1)).toEqual({ x: 161, y: 200 });
  });
  it("takes the straight chain after the merge along, the chain's way out to what stays with a jog half way (PUML-160)", () => {
    const [f, g, h] = [node("f", "action"), node("g", "action"), node("h", "decision")];
    const ir = doc([...nodes, f, g, h], [...edges, flow("m", "f"), flow("f", "g"), flow("g", "h"), flow("z", "h")]);
    const { placed, routes } = scene();
    placed.push(at(f, 115, 260, 60, 30), at(g, 115, 320, 60, 30), at(h, 95, 400, 100, 40));
    routes.set(7, { points: [{ x: 145, y: 220 }, { x: 145, y: 260 }] });
    routes.set(8, { points: [{ x: 145, y: 290 }, { x: 145, y: 320 }] });
    routes.set(9, { points: [{ x: 145, y: 350 }, { x: 145, y: 400 }] });
    rowAxis(ir, placed, routes);
    expect([f, g].map((n) => { const p = placed.find((q) => q.node === n)!; return p.x + p.w / 2; })).toEqual([161, 161]);
    expect(placed.find((q) => q.node === h)!.x).toBe(95);
    expect(routes.get(9)!.points).toEqual([{ x: 161, y: 350 }, { x: 161, y: 375 }, { x: 145, y: 375 }, { x: 145, y: 400 }]);
  });
  it("leaves a merge with a way in from outside the row where it is (PUML-160)", () => {
    const { ir, placed, routes } = scene({ held: true });
    rowAxis(ir, placed, routes);
    expect(placed[5].x).toBe(135);
  });
  it("leaves the merge where it is when it would overlap a node, the row still drawn (PUML-160)", () => {
    const o = node("o", "action");
    const { ir, placed, routes } = scene({ nodes: [o] });
    placed.push(at(o, 160, 195, 20, 30));
    rowAxis(ir, placed, routes);
    expect(placed[5].x).toBe(135);
    expect(placed[2].x + placed[2].w / 2).toBe(50);
  });
});
