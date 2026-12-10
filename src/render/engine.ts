/**
 * The engine: render-IR → deterministic SVG.
 *
 * Determinism is the contract: same IR, byte-identical SVG. Layout is the
 * layered algorithm of ELK (REQ-00020-1): hierarchy edges (inheritance /
 * realization) point upward, containers are compound nodes laid out with
 * their children, edges are routed orthogonally around the boxes and
 * labelled by the router; disconnected pieces are packed towards a
 * readable aspect. Sizing uses a fixed monospace metrics table, never font
 * measurement; every coordinate ELK returns is rounded to an integer, so
 * the same IR always yields the same bytes.
 *
 * Theming happens through CSS custom properties on stable classes
 * (`pr-box`, `pr-classifier-<classifier>`, `pr-edge-<kind>`); the engine
 * never hardcodes a palette beyond neutral fallbacks.
 */

import ElkModule from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode, ElkPort } from "elkjs/lib/elk-api.js";

import { type IrEdge, type IrNode, type RenderIr, validateIr } from "./ir.js";
import { renderSequenceSvg } from "./sequence.js";
import { BADGE, CHAR_W, LINE_H, PAD, STYLE, esc, idPrefix, linked, memberMarkup, refAttrs, svgRoot, tokenStyle, tooltip, noticeMarkup, pageMarkup } from "./shared.js";

const SECTION_GAP = 4;
const GAP_X = 40; // between nodes of one layer
const GAP_Y = 56; // between layers
const CONTAINER_PAD = 18;
const CONTAINER_LABEL_H = 22;
const LABEL_CHAR_W = 7; // edge labels are 11px
const LABEL_H = 14;

/** What a relation's text occupies, one line or twenty. */
export function labelBox(text: string): { text: string; width: number; height: number } {
  const lines = text.split("\n");
  return {
    text,
    width: Math.max(...lines.map((l) => l.length)) * LABEL_CHAR_W + 8,
    height: LABEL_H * lines.length,
  };
}

/** A routed edge: the polyline the router chose and where it put the label. */
interface Route {
  points: { x: number; y: number }[];
  /** Where the label is drawn and how big it is, so the frame can hold it. */
  label?: { x: number; y: number; w: number; h: number };
  /** False when the route ends on a bar that another route carries on (PUML-140): no arrowhead of its own. */
  head?: boolean;
}

interface Placed {
  node: IrNode;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where the router put this port's name, when it laid one out. */
  label?: { x: number; y: number; w: number; h: number };
}

export interface RenderOptions {
  /** POC: per-node drag deltas applied after layout; edges re-anchor. */
  positions?: Record<string, { dx: number; dy: number }>;
  /**
   * Theme tokens baked into this drawing, overriding the defaults
   * (`{ "--pr-stroke": "#334155", "--pr-stroke-width": "2" }`). A host page
   * can set these from outside; an SVG written to a file cannot be reached
   * that way, so its producer sets them here.
   */
  tokens?: Record<string, string>;
}

/**
 * Relations that differ only in what they say are drawn as one.
 *
 * Twenty transitions between two states, each with its own trigger, are
 * twenty relations in the model and one line on paper: the router gives each
 * its own channel and every channel wraps the last, so two boxes sixty pixels
 * apart come out 1813 wide. Collapsed, the same twenty are 104 wide and read
 * at a glance.
 *
 * Only relations that are indistinguishable apart from their text collapse:
 * same ends, same kind, same dash, same link. A sequence message never does —
 * its `order` is the row it occupies. The texts are kept, one line each, so
 * nothing the producer said is lost: the labels become the drawn label and
 * the explanations become the explanation.
 */
export function bundleParallel(ir: RenderIr): RenderIr {
  const key = (e: IrEdge) =>
    e.order !== undefined ? null : [e.from, e.to, e.kind, e.dashed ?? false, e.href ?? ""].join("\u0000");
  const groups = new Map<string, IrEdge[]>();
  for (const edge of ir.edges) {
    const k = key(edge);
    if (k === null) continue;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(edge);
  }
  if (![...groups.values()].some((g) => g.length > 1)) return ir;
  const lines = (parts: (string | undefined)[]) => {
    const kept = parts.filter((p): p is string => !!p);
    return kept.length ? kept.join("\n") : undefined;
  };
  const done = new Set<string>();
  const edges: IrEdge[] = [];
  for (const edge of ir.edges) {
    const k = key(edge);
    if (k === null) { edges.push(edge); continue; }
    if (done.has(k)) continue;
    done.add(k);
    const group = groups.get(k)!;
    if (group.length === 1) { edges.push(edge); continue; }
    edges.push({
      ...edge,
      label: lines(group.map((e) => e.label)),
      title: lines(group.map((e) => e.title)),
      // References that disagree say different things about different
      // relations; only one they all share survives the collapse.
      refs: group.every((e) => JSON.stringify(e.refs) === JSON.stringify(edge.refs)) ? edge.refs : undefined,
    });
  }
  return { ...ir, edges };
}

export async function renderSvg(input: unknown, opts: RenderOptions = {}): Promise<string> {
  const ir = bundleParallel(validateIr(input));
  // A lifeline switches the whole document to the time-axis layout;
  // position overrides don't apply there (rows are the layout).
  if (ir.nodes.some((n) => n.kind === "lifeline")) {
    return renderSequenceSvg(ir, opts.tokens);
  }
  // Swimlanes are columns (spike PUML-53): layers from ELK, x from the lane.
  if (ir.nodes.some((n) => n.kind === "container" && n.classifier === "swimlane")) {
    const lanes = await layoutLanes(ir);
    joinAtMerges(ir, lanes.placed, lanes.routes);
    return emit(ir, lanes.placed, lanes.routes, opts.tokens);
  }
  const { placed, routes } = await flowLayout(ir);
  if (opts.positions && Object.keys(opts.positions).length > 0) {
    // Dragged nodes leave the router's polylines behind: edges fall back
    // to straight anchored lines until the next full layout.
    applyDeltas(ir, placed, opts.positions);
    adaptContainers(placed);
    routes.clear();
  }
  return emit(ir, placed, routes, opts.tokens);
}

/** A node's effective delta cascades: its own plus every ancestor
 * container's — dragging a namespace moves its whole subtree. */
export function applyDeltas(
  ir: RenderIr,
  placed: Placed[],
  positions: NonNullable<RenderOptions["positions"]>,
): void {
  const parentOf = new Map(ir.nodes.map((n) => [n.id, n.parent]));
  for (const p of placed) {
    let dx = 0;
    let dy = 0;
    let id: string | undefined = p.node.id;
    while (id) {
      const delta = positions[id];
      if (delta) {
        dx += delta.dx;
        dy += delta.dy;
      }
      id = parentOf.get(id) ?? undefined;
    }
    p.x += dx;
    p.y += dy;
  }
}

/** Containers stretch to enclose their (possibly dragged) children.
 * `placed` lists children before their container, so one forward pass
 * folds bottom-up. */
export function adaptContainers(placed: Placed[]): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  for (const p of placed) {
    if (p.node.kind !== "container") continue;
    const children = placed.filter(
      (c) => c.node.parent === p.node.id && byId.has(c.node.id),
    );
    if (children.length === 0) continue;
    const minX = Math.min(...children.map((c) => c.x)) - CONTAINER_PAD;
    const minY =
      Math.min(...children.map((c) => c.y)) - CONTAINER_PAD - CONTAINER_LABEL_H;
    const maxX = Math.max(...children.map((c) => c.x + c.w)) + CONTAINER_PAD;
    const maxY = Math.max(...children.map((c) => c.y + c.h)) + CONTAINER_PAD;
    p.x = minX;
    p.y = minY;
    p.w = Math.max(maxX - minX, p.node.label.length * CHAR_W + 16);
    p.h = maxY - minY;
  }
}

// ── Layout ───────────────────────────────────────────────────────────────────

const BADGE_W = 20; // badge circle plus the gap before the name
const DOT_W = 12; // visibility dot plus the gap before the member
const NOTE_FOLD = 9; // folded corner of a note

/** A note's lines: the PlantUML `\\n` escape and real newlines both break. */
export function noteLines(node: IrNode): string[] {
  return node.label.split(/\\n|\n/);
}

/** A port is a fixed marker on its block's border, not a laid-out box. */
const PORT = 11;
/** The key a port's laid-out name is filed under, beside the port itself. */
const LABEL_OF = "\u0000label";
/** A port name's size, for the layout to reserve room for it. */
const PORT_LABEL_W = 6;
const PORT_LABEL_H = 10;

export function nodeSize(node: IrNode): { w: number; h: number } {
  if (node.kind === "port") return { w: PORT, h: PORT };
  if (node.kind === "action") {
    const lines = noteLines(node);
    return { w: Math.max(1, ...lines.map((l) => l.length)) * CHAR_W + 2 * PAD + 8, h: lines.length * LINE_H + 2 * PAD - 4 };
  }
  if (node.kind === "decision") {
    if (!node.label) return { w: 24, h: 24 };
    return { w: node.label.length * CHAR_W + 2 * PAD + 28, h: LINE_H + 22 };
  }
  if (node.kind === "start") return { w: 20, h: 20 };
  if (node.kind === "end") return { w: 24, h: 24 };
  if (node.kind === "bar") return { w: 120, h: node.classifier === "split" ? 2 : 6 };
  if (node.kind === "note") {
    const lines = noteLines(node);
    return {
      w: Math.max(1, ...lines.map((l) => l.length)) * CHAR_W + 2 * PAD + NOTE_FOLD,
      h: 2 * PAD + lines.length * LINE_H,
    };
  }
  const headerLines = [headerText(node)];
  if (node.stereotype) headerLines.unshift(`«${node.stereotype}»`);
  const sections = node.sections ?? [];
  const textW = Math.max(
    headerText(node).length * CHAR_W + (node.kind === "box" ? BADGE_W : 0),
    (node.stereotype ?? "").length * CHAR_W + 16,
    ...sections.flat().map((l) => l.length * CHAR_W + DOT_W),
  );
  const w = textW + 2 * PAD;
  const sectionLines = sections.reduce((n, s) => n + s.length, 0);
  const h =
    2 * PAD +
    headerLines.length * LINE_H +
    sections.length * SECTION_GAP +
    sectionLines * LINE_H;
  return { w, h };
}

export function headerText(node: IrNode): string {
  return node.label;
}

// elkjs ships one bundle that is both the CommonJS export and a `default`
// export; pick whichever the host resolved.
type ElkInstance = { layout(graph: ElkNode): Promise<ElkNode> };
const ElkCtor = ((ElkModule as unknown as { default?: unknown }).default ?? ElkModule) as new () => ElkInstance;
const elk = new ElkCtor();

const LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.padding": "[top=0,left=0,bottom=0,right=0]",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.randomSeed": "1",
  "elk.aspectRatio": "1.6",
  "elk.spacing.nodeNode": String(GAP_X),
  "elk.spacing.edgeNode": "24",
  "elk.spacing.edgeEdge": "16",
  "elk.spacing.edgeLabel": "6",
  "elk.layered.spacing.nodeNodeBetweenLayers": String(GAP_Y),
  "elk.layered.spacing.edgeNodeBetweenLayers": "24",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.crossingMinimization.forceNodeModelOrder": "false",
  "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
  "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
  "elk.edgeLabels.placement": "CENTER",
  "elk.layered.edgeLabels.sideSelection": "SMART_DOWN",
};

/** Flow diagrams (activity, state): the frontends emit nodes in source
 * order, so an edge into an earlier node is the loop's way back. Breaking
 * cycles by model order reverses exactly that edge; ELK's default greedy
 * pass can pick another one and draw a while or a repeat upside down, the
 * start mid-page and the body above its decision (PUML-128). */
const FLOW_OPTIONS = {
  "elk.layered.spacing.nodeNodeBetweenLayers": "36",
  "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  // a straight arrow's label on its right, beside it, as PlantUML (PUML-142)
  "elk.layered.edgeLabels.sideSelection": "ALWAYS_UP",
};

const UPWARD = new Set(["inheritance", "realization"]);
const DIAMOND = new Set(["composition", "aggregation"]);
const PACK_SUFFIX = "\u0000pack"; // never a real IR id

/** A partition already laid out as its own drawing (PUML-139): the parent
 * lays it out as a box of this size, and an edge that crosses its border
 * ends at one of its ports, put where the inner node it reaches lies. */
export interface FixedBox {
  w: number;
  h: number;
  ports: { id: string; x: number; y: number }[];
}

/** What a parent layout takes from its partitions: the boxes, by node id,
 * and the port each crossing edge (by index) leaves from or arrives at. */
export interface Fixed {
  boxes?: Map<string, FixedBox>;
  ends?: Map<number, { from?: string; to?: string }>;
}

interface ElkGraph {
  root: ElkNode;
  /** Id of the ELK node each IR edge (by index) was declared on: its
   * polyline comes back relative to that node. */
  edgeHome: Map<number, string>;
  /** IR edges (by index) left out of ELK, drawn straight across a row
   * (PUML-131). */
  across: Set<number>;
}

/** The ELK graph of the IR (REQ-00020-1). Containers are compound nodes,
 * boxes and notes leaves. At every level the children are split into
 * connected components by the edges that cross between them: a level with
 * several components is packed (rectpacking towards the aspect ratio), each
 * multi-node component laid out inside an invisible layered node, the
 * edge-less children placed as loose boxes. Hierarchy edges are reversed so
 * bases sit above their subtypes. */
export function toElk(ir: RenderIr, fixed: Fixed = {}): ElkGraph {
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  const containers = new Set(ir.nodes.filter((n) => n.kind === "container").map((n) => n.id));
  const parentOf = (n: IrNode) => (n.parent && containers.has(n.parent) && byId.has(n.parent) && n.parent !== n.id ? n.parent : "root");
  // A port belongs to its block's boundary, so it is neither a node of the
  // graph nor a child of anything: it becomes an ELK port on its owner, and
  // every piece of hierarchy logic below reads the owner in its place.
  const ports = ir.nodes.filter((n) => n.kind === "port" && n.parent && byId.has(n.parent));
  const ownerOf = (id: string): string => byId.get(id)?.kind === "port" ? (byId.get(id)!.parent ?? id) : id;
  const elkNodes = new Map<string, ElkNode>();
  const kids = new Map<string, IrNode[]>();
  for (const node of ir.nodes) {
    if (node.kind === "port") continue;
    if (elkNodes.has(node.id)) continue; // a reopened container is one compound node
    const box = fixed.boxes?.get(node.id);
    if (box) {
      elkNodes.set(node.id, {
        id: node.id,
        width: box.w,
        height: box.h,
        children: [],
        edges: [],
        ports: box.ports.map((q) => ({ id: q.id, x: q.x, y: q.y, width: 0, height: 0 })),
        layoutOptions: { "elk.portConstraints": "FIXED_POS" },
      });
      const p = parentOf(node);
      (kids.get(p) ?? kids.set(p, []).get(p)!).push(node);
      continue;
    }
    const { w, h } = nodeSize(node);
    elkNodes.set(node.id, {
      id: node.id,
      width: w,
      height: h,
      children: [],
      edges: [],
      layoutOptions:
        node.kind === "container"
          ? {
              "elk.hierarchyHandling": "INCLUDE_CHILDREN",
              "elk.padding": `[top=${CONTAINER_LABEL_H + CONTAINER_PAD},left=${CONTAINER_PAD},bottom=${CONTAINER_PAD},right=${CONTAINER_PAD}]`,
            }
          : {},
    });
    const p = parentOf(node);
    (kids.get(p) ?? kids.set(p, []).get(p)!).push(node);
  }
  // the child of `level` on the way up from `id`
  const childAt = (id: string, level: string): string | undefined => {
    // A port stands for its block here: the block is what the level holds,
    // and without this the edge is dropped and drawn as a straight line.
    let cur: IrNode | undefined = byId.get(ownerOf(id));
    while (cur) {
      const p = parentOf(cur);
      if (p === level) return cur.id;
      cur = byId.get(p);
    }
    return undefined;
  };
  const lcaOf = (a: string, b: string): string => {
    const chain: string[] = [];
    for (let cur = byId.get(a); cur; cur = byId.get(parentOf(cur))) chain.push(parentOf(cur));
    for (let cur = byId.get(b); cur; cur = byId.get(parentOf(cur))) {
      const p = parentOf(cur);
      if (chain.includes(p)) return p;
    }
    return "root";
  };
  const isAncestor = (maybe: string, of: string) => {
    for (let cur = byId.get(of); cur; cur = byId.get(parentOf(cur))) if (parentOf(cur) === maybe) return true;
    return false;
  };
  const edgesAt = new Map<string, number[]>();
  // A child whose subtree holds the end of an edge that reaches above its
  // level must stay on the router's spine (never inside a packed box), or
  // the layered layout above cannot see that end.
  const pinned = new Map<string, Set<string>>();
  const pin = (endpoint: string, lca: string) => {
    for (let cur = byId.get(endpoint); cur && parentOf(cur) !== lca; cur = byId.get(parentOf(cur))) {
      const level = parentOf(cur);
      (pinned.get(level) ?? pinned.set(level, new Set()).get(level)!).add(cur.id);
    }
  };
  const PORT_GAP = 18;
  const perSide = new Map<string, number>();
  const widest = new Map<string, number>();
  for (const port of ports) {
    const host = elkNodes.get(port.parent!);
    if (!host) continue;
    const side = sideOf(port).toUpperCase();
    // A container has empty padding inside its border, so its names are laid
    // out there: nested blocks put their borders a few pixels apart, and two
    // names written outwards across that gap land on top of each other. A box
    // is full of its own text and the router sizes it from that text, not from
    // its children, so its names stay outside and above, where nothing is.
    const insideOwner = byId.get(port.parent!)?.kind === "container";
    (host.ports ??= []).push({
      id: port.id,
      width: PORT,
      height: PORT,
      ...(insideOwner
        ? { labels: [{ text: port.label, width: port.label.length * PORT_LABEL_W, height: PORT_LABEL_H }] }
        : {}),
      layoutOptions: { "elk.port.side": side },
    } as ElkPort);
    // Fixed sides only where ports were declared: switching it on globally
    // would move every diagram that has none. A container with ports also
    // routes across its own boundary, which ELK only does when the level is
    // laid out together with its children.
    host.layoutOptions = {
      ...host.layoutOptions,
      "elk.portConstraints": "FIXED_SIDE",
      "elk.spacing.portPort": `${PORT_GAP}`,
      ...(insideOwner
        ? {
            "elk.portLabels.placement": "INSIDE",
            "elk.nodeSize.constraints": "PORT_LABELS NODE_LABELS MINIMUM_SIZE",
            "elk.spacing.labelPort": "5",
          }
        : {}),
      ...(byId.get(port.parent!)?.kind === "container"
        ? { "elk.hierarchyHandling": "INCLUDE_CHILDREN" }
        : {}),
    };
    // A block must be tall (or wide) enough for the side that carries the
    // most ports, or ELK stacks them past its own border.
    const key = `${port.parent}:${side}`;
    const n = (perSide.get(key) ?? 0) + 1;
    perSide.set(key, n);
    const span = n * PORT + (n - 1) * PORT_GAP + 2 * PORT_GAP;
    if (side === "WEST" || side === "EAST") host.height = Math.max(host.height ?? 0, span);
    else host.width = Math.max(host.width ?? 0, span);
    if (insideOwner) {
      const wide = `${port.parent}:${side}:label`;
      widest.set(wide, Math.max(widest.get(wide) ?? 0, port.label.length * PORT_LABEL_W));
    }
  }
  // Names laid out inside need the block to be wide enough to hold both sides
  // at once. A container with children is sized from them and has room to
  // spare; one with only ports — a block whose parts live in another file —
  // is sized from nothing, and the router collapses it to its minimum, piling
  // every name into the same few pixels. So the minimum is what its own names
  // need (REQ: the names of a port are readable).
  for (const [id, host] of elkNodes) {
    if (!host.ports?.length || byId.get(id)?.kind !== "container") continue;
    const west = widest.get(`${id}:WEST:label`) ?? 0;
    const east = widest.get(`${id}:EAST:label`) ?? 0;
    const header = (byId.get(id)?.label.length ?? 0) * CHAR_W;
    const width = Math.max(west + east + 4 * CONTAINER_PAD + PORT * 2, header + 2 * CONTAINER_PAD);
    host.layoutOptions = {
      ...host.layoutOptions,
      "elk.nodeSize.minimum": `(${Math.round(width)},${Math.round(host.height ?? 0)})`,
    };
  }
  // A node laid out beside another (PUML-131) shares its row: the edge
  // between the two cannot be a layered edge, which always goes down a
  // layer, so it is left out of ELK and drawn straight across afterwards.
  // The same holds for a note `beside` or `before` the node it is attached
  // to (PUML-132): the edge between the two runs across the row, either way.
  const across = new Set<number>();
  const rowmate = (n: IrNode | undefined) => n?.beside ?? n?.before;
  ir.edges.forEach((e, i) => {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    // Top level only: inside a container ELK lays the hierarchy out in one
    // pass and drops the in-layer order, so the row would come out mirrored
    // (PUML-139); there the chain keeps its staircase.
    if ((rowmate(to) === e.from || rowmate(from) === e.to) && !to?.parent && !from?.parent) across.add(i);
  });
  ir.edges.forEach((e, i) => {
    if (across.has(i)) return;
    if (!elkNodes.has(ownerOf(e.from)) || !elkNodes.has(ownerOf(e.to))) return;
    // an edge between a node and its own container is not a graph edge
    // for the router: it is drawn as a straight anchored line instead.
    // A port is the exception — a boundary signal wired to something
    // inside is exactly what the router's hierarchical ports are for.
    const onBoundary = byId.get(e.from)?.kind === "port" || byId.get(e.to)?.kind === "port";
    if (!onBoundary && (isAncestor(ownerOf(e.from), ownerOf(e.to)) || isAncestor(ownerOf(e.to), ownerOf(e.from)))) return;
    const level = lcaOf(ownerOf(e.from), ownerOf(e.to));
    (edgesAt.get(level) ?? edgesAt.set(level, []).get(level)!).push(i);
    pin(ownerOf(e.from), level);
    pin(ownerOf(e.to), level);
  });
  const edgeHome = new Map<number, string>();
  // an if's or a switch's outer branches leave from the diamond's side corners (PUML-148)
  // With ports fixed, every edge of the diamond needs one: what comes in arrives at its top vertex, the middle
  // branches leave its bottom one.
  const corners = branchCorners(ir);
  const cornerEnd = new Map<number, { from?: string; to?: string }>();
  for (const id of new Set([...corners.keys()].map((i) => ir.edges[i].from))) {
    const d = elkNodes.get(id);
    if (!d) continue;
    const w = d.width ?? 0;
    const h = d.height ?? 0;
    const port = (name: string, x: number, y: number) => ({ id: `${id}\u0000${name}`, x, y, width: 0, height: 0 });
    d.ports = [port("north", w / 2, 0), port("south", w / 2, h), port("west", 0, h / 2), port("east", w, h / 2)];
    d.layoutOptions = { ...d.layoutOptions, "elk.portConstraints": "FIXED_POS" };
    ir.edges.forEach((e, i) => {
      if (e.to === id) cornerEnd.set(i, { ...cornerEnd.get(i), to: `${id}\u0000north` });
      if (e.from === id) cornerEnd.set(i, { ...cornerEnd.get(i), from: `${id}\u0000${corners.get(i) ?? "south"}` });
    });
  }
  const elkEdge = (i: number): ElkExtendedEdge => {
    const edge = ir.edges[i];
    const up = UPWARD.has(edge.kind) || wayBack(ir, edge);
    const from = fixed.ends?.get(i)?.from ?? cornerEnd.get(i)?.from ?? edge.from;
    const to = fixed.ends?.get(i)?.to ?? cornerEnd.get(i)?.to ?? edge.to;
    return {
      id: `e${i}`,
      sources: [up ? to : from],
      targets: [up ? from : to],
      // a branch's label sits where it leaves its decision, as PlantUML puts
      // it at the diamond's corner, not half way down the edge (PUML-133)
      labels: edge.label
        ? [{ ...labelBox(edge.label), ...(byId.get(edge.from)?.kind === "decision" && edge.kind === "flow" ? { layoutOptions: { "elk.edgeLabels.placement": "TAIL" } } : {}) }]
        : undefined,
    } as ElkExtendedEdge;
  };
  // A diagram with boundary ports is a block diagram: its signals enter on
  // the west border and leave on the east one, so the whole drawing reads
  // left to right. Laid out downwards instead, every wire has to turn two
  // corners to reach a port, and a chain of three blocks looks like a
  // detour. Ports on the north or south border say the opposite, so the
  // direction follows whichever border the ports actually use.
  // A chain of blocks laid out in one direction becomes one very long row,
  // and a drawing that wide is shown shrunk to fit: the boxes end up a few
  // pixels tall. Wrapping cuts the chain into rows towards the declared
  // aspect ratio, which is what keeps a large diagram legible — measured on
  // six chained subsystems, 3080x116 (26:1) becomes 1040x446 (2.3:1).
  const sides = ir.nodes.filter((n) => n.kind === "port").map((n) => sideOf(n));
  const acrossSides = sides.filter((s) => s === "west" || s === "east").length;
  const blockFlow = acrossSides > sides.length - acrossSides;
  const root: ElkNode = { id: "root", layoutOptions: { ...LAYOUT_OPTIONS, ...(blockFlow ? { "elk.direction": "RIGHT", "elk.layered.wrapping.strategy": "SINGLE_EDGE", "elk.layered.wrapping.correctionFactor": "1.0" } : {}), ...(ir.edges.some((e) => e.kind === "flow") ? FLOW_OPTIONS : {}) }, children: [], edges: [] };

  const place = (level: string, host: ElkNode) => {
    const children = kids.get(level) ?? [];
    const edges = edgesAt.get(level) ?? [];
    // union-find over the level's children by the edges crossing between them
    const rep = new Map<string, string>(children.map((c) => [c.id, c.id]));
    const find = (x: string): string => (rep.get(x) === x ? x : (rep.set(x, find(rep.get(x)!)), rep.get(x)!));
    const linked = new Set<string>();
    for (const i of edges) {
      const a = childAt(ir.edges[i].from, level);
      const b = childAt(ir.edges[i].to, level);
      if (!a || !b) continue;
      linked.add(a);
      linked.add(b);
      if (a !== b) rep.set(find(a), find(b));
    }
    // a node laid out in another's row is one piece with it, though no
    // layered edge joins them (PUML-131, PUML-132)
    for (const c of children) {
      const mate = rowmate(c);
      if (!mate || !rep.has(mate)) continue;
      linked.add(c.id);
      linked.add(mate);
      if (find(c.id) !== find(mate)) rep.set(find(c.id), find(mate));
    }
    const groups = new Map<string, IrNode[]>();
    for (const c of children) (groups.get(find(c.id)) ?? groups.set(find(c.id), []).get(find(c.id))!).push(c);
    const pinnedHere = pinned.get(level) ?? new Set<string>();
    const spine = new Set<string>(); // children that stay directly under the host
    for (const g of groups.values()) if (g.some((c) => pinnedHere.has(c.id))) for (const c of g) spine.add(c.id);
    const loose = children.filter((c) => !linked.has(c.id) && !spine.has(c.id));
    const components = [...groups.values()].filter((g) => g.some((c) => linked.has(c.id)) && !spine.has(g[0].id));
    const pieces = components.length + loose.length;
    // A host with ports keeps one layout: its children are placed against a
    // boundary, and packing them into sub-components would fight it.
    if ((host.ports?.length ?? 0) > 0 || pieces <= 1 || (spine.size === 0 && components.length === 1 && loose.length === 0)) {
      // one piece: the host's own layered layout handles it
      for (const c of children) host.children!.push(elkNodes.get(c.id)!);
      for (const i of edges) {
        host.edges!.push(elkEdge(i));
        edgeHome.set(i, host.id);
      }
    } else {
      for (const c of children) if (spine.has(c.id)) host.children!.push(elkNodes.get(c.id)!);
      for (const i of edges) {
        const a = childAt(ir.edges[i].from, level);
        if (a && spine.has(a)) {
          host.edges!.push(elkEdge(i));
          edgeHome.set(i, host.id);
        }
      }
      const pack: ElkNode = {
        id: `${host.id}${PACK_SUFFIX}`,
        children: [],
        layoutOptions: { "elk.algorithm": "rectpacking", "elk.aspectRatio": "1.6", "elk.spacing.nodeNode": String(GAP_X), "elk.padding": "[top=0,left=0,bottom=0,right=0]" },
      };
      host.children!.push(pack);
      components.forEach((group, k) => {
        const comp: ElkNode = {
          id: `${host.id}${PACK_SUFFIX}${k}`,
          children: group.map((c) => elkNodes.get(c.id)!),
          edges: [],
          layoutOptions: { ...LAYOUT_OPTIONS, "elk.padding": "[top=0,left=0,bottom=0,right=0]" },
        };
        const members = new Set(group.map((c) => c.id));
        for (const i of edges) {
          const a = childAt(ir.edges[i].from, level);
          if (a && members.has(a)) {
            comp.edges!.push(elkEdge(i));
            edgeHome.set(i, comp.id);
          }
        }
        pack.children!.push(comp);
      });
      for (const c of loose) pack.children!.push(elkNodes.get(c.id)!);
    }
    for (const c of children) if (c.kind === "container") place(c.id, elkNodes.get(c.id)!);
  };
  place("root", root);
  // Layout hints (PUML-135): a node `under` another returns to that node's
  // axis. An invisible edge between the two, kept straight, pulls it there;
  // it is laid out with the rest and never drawn. Only between two nodes
  // laid out in the same host: across hosts it has nothing to straighten.
  const hostOf = new Map<string, ElkNode>();
  const indexHosts = (host: ElkNode) => {
    for (const c of host.children ?? []) {
      hostOf.set(c.id, host);
      indexHosts(c);
    }
  };
  indexHosts(root);
  ir.nodes.forEach((n, k) => {
    const host = n.under ? hostOf.get(n.id) : undefined;
    if (!host || hostOf.get(n.under!) !== host) return;
    host.edges!.push({
      id: `h${k}`,
      sources: [n.under!],
      targets: [n.id],
      layoutOptions: { "elk.layered.priority.straightness": "100", "elk.layered.priority.direction": "100" },
    } as ElkExtendedEdge);
  });
  // A row of nodes `beside` or `before` one another hangs from whatever
  // comes into the node the row grows from, by invisible edges, so it lands
  // in that node's layer. Its side within the layer comes from model order
  // (LAYOUT_OPTIONS): of the edges leaving one node, the first written goes
  // left, so a node before its mate hangs by an edge listed ahead of all
  // the others, and one beside it by an edge listed after them. ELK's
  // in-layer constraints would say it directly but elkjs ignores them.
  const rowHead = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    while (rowmate(byId.get(cur)) && !seen.has(cur)) {
      seen.add(cur);
      cur = rowmate(byId.get(cur))!;
    }
    return cur;
  };
  ir.nodes.forEach((n, k) => {
    const mate = rowmate(n);
    const host = mate ? hostOf.get(n.id) : undefined;
    if (host !== root || hostOf.get(mate!) !== host) return;
    const head = rowHead(n.id);
    ir.edges.forEach((e, j) => {
      if (e.to !== head || across.has(j) || hostOf.get(e.from) !== host) return;
      const hang = { id: `b${k}_${j}`, sources: [e.from], targets: [n.id] } as ElkExtendedEdge;
      if (n.before) host.edges!.unshift(hang);
      else host.edges!.push(hang);
    });
  });
  // A port is part of its owner's boundary, so an edge between a port and
  // something inside that owner is reported in the owner's coordinates,
  // whichever edge list it ended up in. The frame has to say the same.
  for (const [i, e] of ir.edges.entries()) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (from?.kind !== "port" && to?.kind !== "port") continue;
    const owner = from?.kind === "port" ? parentOf(from) : parentOf(to!);
    const other = from?.kind === "port" ? e.to : e.from;
    if (edgeHome.has(i) && isAncestor(owner, ownerOf(other))) edgeHome.set(i, owner);
  }
  return { root, edgeHome, across };
}

/** Absolute (rounded) positions of every laid-out node. */
export function absolutePositions(root: ElkNode): Map<string, { x: number; y: number; w: number; h: number }> {
  const out = new Map<string, { x: number; y: number; w: number; h: number }>();
  const walk = (node: ElkNode, ox: number, oy: number) => {
    for (const child of node.children ?? []) {
      const x = ox + (child.x ?? 0);
      const y = oy + (child.y ?? 0);
      out.set(child.id, { x: Math.round(x), y: Math.round(y), w: Math.round(child.width ?? 0), h: Math.round(child.height ?? 0) });
      for (const port of child.ports ?? []) {
        const px = x + (port.x ?? 0);
        const py = y + (port.y ?? 0);
        out.set(port.id, {
          x: Math.round(px),
          y: Math.round(py),
          w: Math.round(port.width ?? 0),
          h: Math.round(port.height ?? 0),
        });
        // The name the router placed for this port, in the same space.
        const label = (port as ElkPort & { labels?: { x?: number; y?: number; width?: number; height?: number }[] }).labels?.[0];
        if (label) {
          out.set(`${port.id}${LABEL_OF}`, {
            x: Math.round(px + (label.x ?? 0)),
            y: Math.round(py + (label.y ?? 0)),
            w: Math.round(label.width ?? 0),
            h: Math.round(label.height ?? 0),
          });
        }
      }
      walk(child, x, y);
    }
  };
  walk(root, PAD, PAD);
  return out;
}

/** The layout of a drawing whose partitions are each laid out as a drawing
 * of their own (PUML-139). ELK lays a container's contents out in one pass
 * with the rest and drops their in-layer order, so inside a partition an
 * elseif chain stayed a staircase, and the rules that run after ELK (a
 * loop's exits, its way back, the joins at a merge) never reached it
 * (PUML-146). Each top-level partition's contents go through this same
 * function, so every rule of the top level holds inside it, nested
 * partitions included; the parent then lays the partition out as a box of
 * that size, and an edge that crosses its border ends at a port on the box
 * straight above (or below) the inner node it reaches, joined to it by a
 * vertical piece. Composite states and swimlanes keep their own layouts. */
export async function flowLayout(ir: RenderIr): Promise<{ placed: Placed[]; routes: Map<number, Route> }> {
  // one level: ELK's layout, then the flow rules after it
  const levelLayout = async (level: RenderIr, fixed: Fixed = {}) => {
    // what follows a while goes below its loop: layout-only edges, dropped once the layout is done (PUML-144)
    const hints = exitHints(level);
    const out = await layout(hints.length ? { ...level, edges: [...level.edges, ...hints] } : level, fixed);
    for (const i of [...out.routes.keys()]) if (i >= level.edges.length) out.routes.delete(i);
    // straight runs onto their axis first, so the loops' channels go round them (PUML-154)
    onAxis(level, out.placed, out.routes, "runs");
    loopRoutes(level, out.placed, out.routes);
    backwardBeside(level, out.placed, out.routes);
    onAxis(level, out.placed, out.routes);
    rowAxis(level, out.placed, out.routes);
    spanBars(level, out.placed, out.routes);
    barAxis(level, out.placed, out.routes);
    barLanding(level, out.placed, out.routes);
    forkMerge(level, out.placed, out.routes);
    cornerLevel(level, out.placed, out.routes);
    joinAtMerges(level, out.placed, out.routes);
    return out;
  };
  const parts = ir.nodes.filter((n) => n.kind === "container" && n.classifier === "partition" && !n.parent);
  if (parts.length === 0) return levelLayout(ir);
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  const partIds = new Set(parts.map((p) => p.id));
  // the top-level partition a node sits in, the partition itself left out
  const holder = (id: string): string | undefined => {
    const seen = new Set<string>();
    let n = byId.get(id);
    while (n?.parent && !seen.has(n.id)) {
      seen.add(n.id);
      n = byId.get(n.parent);
    }
    return n && n.id !== id && partIds.has(n.id) ? n.id : undefined;
  };
  // the edges that cross a partition's border, laid out by the parent
  const outer = ir.edges.flatMap((e, i) => {
    const a = holder(e.from);
    const b = holder(e.to);
    if (a && a === b) return []; // laid out inside
    if ((a ?? e.from) === (b ?? e.to)) return []; // a partition's own node to the partition: nothing to cross
    return [i];
  });
  const broke = breaks(ir);
  // each crossing edge's piece inside its partition, in the partition's own drawing (`${index}:from|to`)
  const pieces = new Map<string, { x: number; y: number }[]>();
  const boxes = new Map<string, FixedBox>();
  const inner = new Map<string, { placed: Placed[]; routes: Map<number, Route>; edges: number[]; dx: number; dy: number }>();
  for (const p of parts) {
    const nodes = ir.nodes
      .filter((n) => holder(n.id) === p.id)
      .map((n) => {
        if (n.parent !== p.id) return n;
        const { parent: _, ...rest } = n;
        return rest as IrNode;
      });
    const edges = ir.edges.flatMap((e, i) => (holder(e.from) === p.id && holder(e.to) === p.id ? [i] : []));
    const sub = await flowLayout({ ...ir, nodes, edges: edges.map((i) => ir.edges[i]) });
    const xs: number[] = [];
    const ys: number[] = [];
    for (const q of sub.placed) xs.push(q.x, q.x + q.w), ys.push(q.y, q.y + q.h);
    for (const r of sub.routes.values()) {
      for (const pt of r.points) xs.push(pt.x), ys.push(pt.y);
      if (r.label) xs.push(r.label.x, r.label.x + r.label.w), ys.push(r.label.y - r.label.h, r.label.y);
    }
    const bounds = xs.length
      ? { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
      : { left: 0, right: 0, top: 0, bottom: 0 };
    // a break out of the partition takes its decision's bottom vertex: the decision's other branch inside goes out
    // of the right corner first, when that crosses nothing (PUML-162)
    for (const i of outer) {
      if (!broke.has(i) || holder(ir.edges[i].from) !== p.id) continue;
      const s = sub.placed.find((q) => q.node.id === ir.edges[i].from);
      const own = edges.flatMap((j, k) => (ir.edges[j].from === ir.edges[i].from && ir.edges[j].kind === "flow" ? [k] : []));
      if (!s || own.length !== 1 || !sub.routes.has(own[0])) continue;
      const u = sub.placed.find((q) => q.node.id === ir.edges[edges[own[0]]].to);
      const r = sub.routes.get(own[0])!;
      if (!u || r.points[0].y !== s.y + s.h) continue;
      const side = breakSide(s, u);
      const rest = [...sub.routes].filter(([k]) => k !== own[0]).map(([, o]) => o.points);
      const fits = side.every((pt, k) => k === 0 || !segmentCrosses(sub.placed.filter((q) => q.node.kind !== "container"), side[k - 1].x, side[k - 1].y, pt.x, pt.y, [s, u])) && !rest.some((o) => routesCross(side, o));
      if (!fits) continue;
      const l = ir.edges[edges[own[0]]].label;
      const w = (l?.length ?? 0) * LABEL_CHAR_W;
      sub.routes.set(own[0], { ...r, points: side, label: l ? { x: side[0].x + 4, y: side[0].y - 4, w, h: LABEL_H } : undefined });
      for (const pt of side) xs.push(pt.x);
    }
    const innerRoutes = [...sub.routes.values()].map((r) => r.points);
    for (const i of outer) {
      const e = ir.edges[i];
      for (const [end, id] of [["from", e.from], ["to", e.to]] as const) {
        if (holder(id) !== p.id) continue;
        const piece = borderPiece(sub.placed, innerRoutes, id, end === "from", bounds, end === "from" && broke.has(i));
        pieces.set(`${i}:${end}`, piece);
        for (const pt of piece) xs.push(pt.x);
      }
    }
    const minX = xs.length ? Math.min(...xs) : 0;
    const minY = ys.length ? Math.min(...ys) : 0;
    const cw = xs.length ? Math.max(...xs) - minX : 0;
    const ch = ys.length ? Math.max(...ys) - minY : 0;
    const w = Math.round(Math.max(cw + 2 * CONTAINER_PAD, headerText(p).length * CHAR_W + 2 * CONTAINER_PAD));
    const h = Math.round(ch + CONTAINER_LABEL_H + 2 * CONTAINER_PAD);
    // content offset inside the box, centred across it
    const dx = Math.round((w - cw) / 2) - minX;
    const dy = CONTAINER_LABEL_H + CONTAINER_PAD - minY;
    boxes.set(p.id, { w, h, ports: [] });
    inner.set(p.id, { ...sub, edges, dx, dy });
  }
  const ends = new Map<number, { from?: string; to?: string }>();
  // a piece's point on the partition's border, in the box's own coordinates
  const portX = (i: number, end: "from" | "to", part: string) => {
    const piece = pieces.get(`${i}:${end}`)!;
    return Math.round((end === "from" ? piece[piece.length - 1] : piece[0]).x + inner.get(part)!.dx);
  };
  outer.forEach((i, k) => {
    const e = ir.edges[i];
    const a = holder(e.from);
    const b = holder(e.to);
    const end: { from?: string; to?: string } = {};
    if (a) {
      end.from = `${a}\u0000out${k}`;
      boxes.get(a)!.ports.push({ id: end.from, x: portX(i, "from", a), y: boxes.get(a)!.h });
    }
    if (b) {
      end.to = `${b}\u0000in${k}`;
      boxes.get(b)!.ports.push({ id: end.to, x: portX(i, "to", b), y: 0 });
    }
    if (a || b) ends.set(k, end);
  });
  const parentIr: RenderIr = {
    ...ir,
    nodes: ir.nodes.filter((n) => !holder(n.id)),
    edges: outer.map((i) => ({ ...ir.edges[i], from: holder(ir.edges[i].from) ?? ir.edges[i].from, to: holder(ir.edges[i].to) ?? ir.edges[i].to })),
  };
  const top = await levelLayout(parentIr, { boxes, ends });
  const placed: Placed[] = [];
  const routes = new Map<number, Route>();
  for (const p of parts) {
    const at = top.placed.find((q) => q.node.id === p.id);
    const k = inner.get(p.id)!;
    if (!at) continue;
    k.dx += at.x;
    k.dy += at.y;
    const move = (pt: { x: number; y: number }) => ({ x: pt.x + k.dx, y: pt.y + k.dy });
    for (const q of k.placed) placed.push({ ...q, node: byId.get(q.node.id) ?? q.node, x: q.x + k.dx, y: q.y + k.dy, label: q.label && { ...q.label, ...move(q.label) } });
    for (const [j, r] of k.routes) routes.set(k.edges[j], { ...r, points: r.points.map(move), label: r.label && { ...r.label, ...move(r.label) } });
  }
  placed.push(...top.placed);
  outer.forEach((i, k) => {
    const r = top.routes.get(k);
    if (!r) return;
    const e = ir.edges[i];
    const a = holder(e.from);
    const b = holder(e.to);
    // the inner pieces, moved with their partition's drawing, meet the parent's route at the ports
    const moved = (part: string, end: "from" | "to") => {
      const k = inner.get(part)!;
      return pieces.get(`${i}:${end}`)!.map((pt) => ({ x: Math.round(pt.x + k.dx), y: Math.round(pt.y + k.dy) }));
    };
    const head = a ? moved(a, "from") : [];
    const tail = b ? moved(b, "to") : [];
    const points = [...head, ...r.points, ...tail].filter((pt, j, all) => j === 0 || pt.x !== all[j - 1].x || pt.y !== all[j - 1].y);
    let label = r.label;
    // a piece that leaves its node from the side carries the label beside its first point (PUML-133's rule)
    if (e.label && head.length > 2) {
      const first = points[0];
      const w = e.label.length * LABEL_CHAR_W;
      // (a break's drop from the bottom vertex: beside the drop, PUML-162)
      label = points[1].x === first.x ? { x: first.x + 6, y: first.y + 13, w, h: LABEL_H } : { x: first.x + (points[1].x < first.x ? -4 - w : 4), y: first.y - 4, w, h: LABEL_H };
    }
    routes.set(i, { ...r, points, label });
  });
  // children before their container, deepest containers first (as layout())
  const depth = (n: IrNode) => {
    let d = 0;
    for (let id = n.parent; id; id = byId.get(id)?.parent) d++;
    return d;
  };
  placed.sort((p, q) => Number(p.node.kind === "container") - Number(q.node.kind === "container") || (p.node.kind === "container" ? depth(q.node) - depth(p.node) : 0));
  return { placed, routes };
}

/** The piece of an edge that crosses a partition's border, inside the
 * partition's own drawing: from the node down to the drawing's bottom
 * (`leaving`), or from its top down to the node. Straight when that crosses
 * no other node and no route; otherwise from the node's side across to a
 * channel just outside the drawing and along it, on the left as a loop's
 * exits go (PUML-144), on the right when the left one is blocked too. A
 * break inside a partition left from the middle of it straight through what
 * follows (PUML-147). A break (`fromBottom`) that can't go straight leaves its
 * decision's bottom vertex, a short drop, then the left channel (PUML-162). */
export function borderPiece(
  placed: Placed[],
  routes: { x: number; y: number }[][],
  id: string,
  leaving: boolean,
  bounds: { left: number; right: number; top: number; bottom: number },
  fromBottom = false,
): { x: number; y: number }[] {
  const q = placed.find((p) => p.node.id === id)!;
  // the node itself and the partitions around it are not in the way
  const around = placed.filter((p) => p === q || (p.node.kind === "container" && p.x <= q.x && p.y <= q.y && p.x + p.w >= q.x + q.w && p.y + p.h >= q.y + q.h));
  const clear = (points: { x: number; y: number }[]) =>
    points.every((pt, i) => i === 0 || !segmentCrosses(placed, points[i - 1].x, points[i - 1].y, pt.x, pt.y, around)) &&
    !routes.some((r) => routesCross(points, r));
  const cx = Math.round(q.x + q.w / 2);
  const straight = leaving ? [{ x: cx, y: q.y + q.h }, { x: cx, y: bounds.bottom }] : [{ x: cx, y: bounds.top }, { x: cx, y: q.y }];
  if (clear(straight)) return straight;
  const my = Math.round(q.y + q.h / 2);
  const side = (x: number, channel: number) => (leaving ? [{ x, y: my }, { x: channel, y: my }, { x: channel, y: bounds.bottom }] : [{ x: channel, y: bounds.top }, { x: channel, y: my }, { x, y: my }]);
  // a break: its decision's bottom vertex, a short drop, then the left channel (PUML-162)
  const drop = [{ x: cx, y: q.y + q.h }, { x: cx, y: q.y + q.h + JOIN_DROP }, { x: bounds.left - BACK_GAP, y: q.y + q.h + JOIN_DROP }, { x: bounds.left - BACK_GAP, y: bounds.bottom }];
  if (leaving && fromBottom && clear(drop)) return drop;
  const left = side(q.x, bounds.left - BACK_GAP);
  if (clear(left)) return left;
  const right = side(q.x + q.w, bounds.right + BACK_GAP);
  return clear(right) ? right : left;
}

/** The branches of an if or a switch that leave from a side corner of its
 * diamond, by edge index: the first written goes left, the last right, as
 * PlantUML draws them (PUML-148); the ones between leave from the bottom.
 * An if with no else keeps its branch with actions at the bottom, on the
 * axis, and sends the empty one (straight to the merge) out of the right
 * corner (w2:pC, code-f3 on !90).
 * A loop's decision (a way back in or out, or a branch straight to a way
 * back's source, as a repeat with backward), a decision with a branch that
 * leaves a loop (a break), and a decision in an elseif row keep their own
 * sides (PUML-141/144, PUML-131). */
export function branchCorners(ir: RenderIr): Map<number, "west" | "east"> {
  const out = new Map<number, "west" | "east">();
  let index = emitted.get(ir);
  if (!index) emitted.set(ir, (index = new Map(ir.nodes.map((n, i) => [n.id, i]))));
  const at = index;
  const exits = new Set(loopExits(ir).flatMap((l) => l.exits));
  const inRow = new Set(ir.nodes.flatMap((n) => [n.beside, n.before].filter((x): x is string => !!x).concat(n.beside || n.before ? [n.id] : [])));
  const backs = ir.edges.filter((e) => e.kind === "flow" && (at.get(e.to) ?? 0) < (at.get(e.from) ?? 0));
  for (const d of ir.nodes) {
    if (d.kind !== "decision" || d.classifier === "merge" || inRow.has(d.id)) continue;
    const closes = backs.some((b) => b.from === d.id || b.to === d.id || ir.edges.some((e) => e.from === d.id && e.to === b.from));
    if (closes) continue;
    const branches = ir.edges.flatMap((e, i) => (e.from === d.id && e.kind === "flow" ? [i] : []));
    if (branches.some((i) => exits.has(i))) continue;
    if (branches.length < 2) continue;
    // an if with no else: the branch with actions stays on the axis, the empty one goes round by the right corner
    const empty = branches.filter((i) => ir.nodes[at.get(ir.edges[i].to) ?? -1]?.classifier === "merge");
    if (branches.length === 2 && empty.length === 1) {
      out.set(empty[0], "east");
      continue;
    }
    out.set(branches[0], "west");
    out.set(branches[branches.length - 1], "east");
  }
  return out;
}

/** Each node's place in emission order, built once per IR. */
const emitted = new WeakMap<RenderIr, Map<string, number>>();

/** A loop's way back inside a container: a flow edge into a node emitted
 * earlier, both ends within one container. The engine hands it to ELK
 * reversed (and flips its route back), as it does an upward edge: ELK's
 * model-order cycle breaking (PUML-128) does not reach a container's own
 * graph under INCLUDE_CHILDREN, and set on the container it throws, so a
 * composite state's loop came out upside down (PUML-138). At the top
 * level ELK's own pass already does this, so those edges stay as they are. */
export function wayBack(ir: RenderIr, edge: IrEdge): boolean {
  if (edge.kind !== "flow" || edge.from === edge.to) return false;
  let index = emitted.get(ir);
  if (!index) emitted.set(ir, (index = new Map(ir.nodes.map((n, i) => [n.id, i]))));
  const at = index;
  const from = at.get(edge.from);
  const to = at.get(edge.to);
  if (from === undefined || to === undefined || to >= from) return false;
  const chain = (id: string) => {
    const up: string[] = [];
    for (let p = ir.nodes[at.get(id) ?? -1]?.parent; p && !up.includes(p); p = ir.nodes[at.get(p) ?? -1]?.parent) up.push(p);
    return up;
  };
  const outer = chain(edge.from);
  return chain(edge.to).some((p) => outer.includes(p));
}

export async function layout(ir: RenderIr, fixed: Fixed = {}): Promise<{ placed: Placed[]; routes: Map<number, Route> }> {
  const { root, edgeHome, across } = toElk(ir, fixed);
  const laid = await elk.layout(root);
  const abs = absolutePositions(laid);
  const seen = new Set<string>();
  const placed: Placed[] = [];
  // children before their container (deepest containers first), as
  // applyDeltas/adaptContainers expect; emit() paints them shallow-first.
  const containerDepth = (n: IrNode) => {
    let d = 0;
    for (let id = n.parent; id; id = ir.nodes.find((m) => m.id === id)?.parent) d++;
    return d;
  };
  const order = [
    ...ir.nodes.filter((n) => n.kind !== "container"),
    ...ir.nodes.filter((n) => n.kind === "container").sort((a, b) => containerDepth(b) - containerDepth(a)),
  ];
  for (const node of order) {
    const at = abs.get(node.id);
    if (!at || seen.has(node.id)) continue;
    seen.add(node.id);
    placed.push({ node, x: at.x, y: at.y, w: at.w, h: at.h, label: abs.get(`${node.id}${LABEL_OF}`) });
  }
  const routes = new Map<number, Route>();
  const laidEdges: ElkExtendedEdge[] = [];
  const collect = (node: ElkNode) => {
    laidEdges.push(...((node.edges ?? []) as ElkExtendedEdge[]));
    for (const child of node.children ?? []) collect(child);
  };
  collect(laid);
  for (const edge of laidEdges) {
    if (!edge.id.startsWith("e")) continue; // a layout hint, never drawn
    const index = Number(edge.id.slice(1));
    const original = ir.edges[index];
    const section = edge.sections?.[0];
    if (!original || !section) continue;
    const home = edgeHome.get(index);
    const origin = home && abs.get(home) ? abs.get(home)! : { x: PAD, y: PAD };
    const shift = (p: { x: number; y: number }) => ({ x: Math.round(origin.x + p.x), y: Math.round(origin.y + p.y) });
    let points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map(shift);
    if (UPWARD.has(original.kind) || wayBack(ir, original)) points = points.reverse(); // drawn from subtype to base
    const label = edge.labels?.[0];
    routes.set(index, {
      points,
      label:
        label && label.x !== undefined && label.y !== undefined
          ? { ...shift({ x: label.x, y: label.y + LABEL_H - 3 }), w: label.width ?? 0, h: label.height ?? LABEL_H }
          : undefined,
    });
  }
  for (const i of across) {
    const route = acrossRoute(placed, ir.edges[i]);
    if (route) routes.set(i, route);
  }
  // a branch leaving a side corner carries its label above the line, outside the corner (PUML-133's rule, PUML-148)
  for (const i of branchCorners(ir).keys()) {
    const r = routes.get(i);
    const text = ir.edges[i].label;
    if (!r || !text || r.points.length < 2) continue;
    const [first, next] = r.points;
    const w = text.length * LABEL_CHAR_W;
    routes.set(i, { ...r, label: { x: next.x < first.x ? first.x - 4 - w : first.x + 4, y: first.y - 4, w, h: LABEL_H } });
  }
  return { placed, routes };
}

/** How far right of the nodes it passes a loop's way back runs up (PUML-141), and how far apart two such channels sit. */
export const BACK_GAP = 18;
const BACK_STEP = 10;

/**
 * A loop's way back enters its node from the side (PUML-141).
 *
 * The frontend emits an activity's nodes in source order and the layout
 * breaks cycles by model order, so a flow into a node above its source is a
 * loop's way back, and ELK draws it reversed: out of its source's top and
 * into its target's bottom, where the loop leaves (a while's decision, a
 * repeat's entry diamond), or out of a merge's top corner, where the
 * branches come in. PlantUML leaves the body from below, a diamond from its
 * right corner, runs up a channel just right of the loop's own nodes and
 * enters the loop's node from the right; a source already right of its
 * target goes straight up and turns in. Inner loops take the inner channels;
 * when the right side is taken (another fork branch beside the loop), the
 * mirror on the left. A way back that would cross a node or another edge's
 * route on both sides keeps its route; diagrams without a decision (state machines) are left as they
 * were. Its label sits beside the route's first point, the branch-label rule.
 */
export function loopBackRoutes(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  if (!ir.nodes.some((n) => n.kind === "decision")) return;
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const leaves = solid(placed);
  const backs = ir.edges
    .map((edge, index) => ({ edge, index, s: byId.get(edge.from), t: byId.get(edge.to) }))
    .filter((b): b is { edge: IrEdge; index: number; s: Placed; t: Placed } => b.edge.kind === "flow" && !!b.s && !!b.t && routes.has(b.index) && b.t.y + b.t.h <= b.s.y)
    .sort((a, b) => a.s.y - a.t.y - (b.s.y - b.t.y));
  const taken: { x: number; y0: number; y1: number; own: Set<string> }[] = [];
  for (const { edge, index, s, t } of backs) {
    const ty = Math.round(t.y + t.h / 2);
    const sx = Math.round(s.x + s.w / 2);
    const mine = loopNodes(ir, index);
    const own = leaves.filter((p) => mine.has(p.node.id));
    // through no node and across no other edge's route (code-f3 and w2:pC on !78)
    const others = [...routes].filter(([i]) => i !== index).map(([, r]) => r.points);
    const clear = (points: { x: number; y: number }[]) =>
      points.every((p, i) => i === 0 || !segmentCrosses(leaves, points[i - 1].x, points[i - 1].y, p.x, p.y, [s, t])) &&
      !others.some((route) => routesCross(points, route));
    const set = (points: { x: number; y: number }[]) => {
      // the label beside the route's first point, as a branch's is (the PUML-133 rule)
      const first = points[0];
      const w = (edge.label?.length ?? 0) * LABEL_CHAR_W;
      const label = edge.label ? { x: first.x + (points[1].x < first.x ? -4 - w : 4), y: first.y - 4, w, h: LABEL_H } : undefined;
      routes.set(index, { ...routes.get(index)!, points, label });
    };
    // a source already right of its target goes straight up and turns in
    if (s.x >= t.x + t.w + BACK_GAP) {
      const up = [{ x: sx, y: s.y }, { x: sx, y: ty }, { x: t.x + t.w, y: ty }];
      if (clear(up)) {
        set(up);
        continue;
      }
    }
    // else up a channel on the right; when the right is taken by something else, on the left
    for (const dir of [1, -1]) {
      const edgeOf = (p: Placed) => (dir > 0 ? p.x + p.w : p.x);
      const px = portOf(s, routes.get(index)) ?? sx;
      const start =
        s.node.kind === "decision"
          ? [{ x: edgeOf(s), y: Math.round(s.y + s.h / 2) }]
          : [{ x: px, y: s.y + s.h }, { x: px, y: s.y + s.h + JOIN_DROP }];
      const y0 = start[start.length - 1].y;
      const into = { x: edgeOf(t), y: ty };
      const far = (...xs: number[]) => (dir > 0 ? Math.max(...xs) : Math.min(...xs));
      // just outside the loop's own nodes (the frontend emits them from its target to its source) and its inner
      // loops' channels: beside the loop, not outside its neighbours
      const passed = own.map(edgeOf);
      // only the channels of loops inside this one (PUML-152: a loop beside it, in another fork branch, is not)
      const inner = taken
        .filter((c) => c.y0 < y0 && c.y1 > ty && Math.sign(c.x - into.x) === dir && [...c.own].every((id) => mine.has(id)))
        .map((c) => c.x + dir * (BACK_STEP - BACK_GAP));
      const x = far(edgeOf(s), into.x, ...passed, ...inner) + dir * BACK_GAP;
      const points = [...start, { x, y: y0 }, { x, y: ty }, into];
      if (!clear(points)) continue;
      taken.push({ x, y0: ty, y1: y0, own: mine });
      set(points);
      break;
    }
  }
}

/** The boxes a route must go round at one level: its nodes, and a container laid out as one box there (a
 * partition at its parent's level, its contents drawn apart, PUML-153). */
export function solid(placed: Placed[]): Placed[] {
  const parents = new Set(placed.map((p) => p.node.parent).filter(Boolean));
  return placed.filter((p) => p.node.kind !== "container" || !parents.has(p.node.id));
}

/** Where a route leaves a box laid out as one (a partition's port on its bottom), when it does: else nothing. */
export function portOf(s: Placed, r: Route | undefined): number | undefined {
  const first = r?.points[0];
  return s.node.kind === "container" && first && first.y === s.y + s.h ? first.x : undefined;
}

/** A loop's own nodes: those on a path from its way back's target to its source that does not take the way back
 * itself (w2:p23 on !78), the way back being the flow at `back`. */
export function loopNodes(ir: RenderIr, back: number): Set<string> {
  const edge = ir.edges[back];
  const reach = (from: string, next: (e: IrEdge) => [string, string]) => {
    const seen = new Set([from]);
    for (const stack = [from]; stack.length; ) {
      const at = stack.pop()!;
      ir.edges.forEach((e, i) => {
        const [a, b] = next(e);
        if (i !== back && e.kind === "flow" && a === at && !seen.has(b)) seen.add(b) && stack.push(b);
      });
    }
    return seen;
  };
  const down = reach(edge.to, (e) => [e.from, e.to]);
  const up = reach(edge.from, (e) => [e.to, e.from]);
  return new Set([...down].filter((id) => up.has(id)));
}

/**
 * The flows that leave a loop for what follows it (PUML-144): a while's exit
 * and a break, each from one of the loop's own nodes other than a repeat's
 * condition (which goes straight down) to a node the
 * frontend emitted after the loop. With them, the way back's index and the
 * loop's own nodes. Activity only: a way back is a flow into an earlier node,
 * the frontends emitting nodes in source order.
 */
export function loopExits(ir: RenderIr): { back: number; own: Set<string>; exits: number[] }[] {
  if (!ir.nodes.some((n) => n.kind === "decision")) return [];
  const order = new Map(ir.nodes.map((n, i) => [n.id, i]));
  const out: { back: number; own: Set<string>; exits: number[] }[] = [];
  ir.edges.forEach((edge, back) => {
    if (edge.kind !== "flow" || !(order.get(edge.to)! < order.get(edge.from)!)) return;
    const own = loopNodes(ir, back);
    const last = order.get(edge.from)!;
    // a repeat's condition is the way back's source, or (a backward repeat) leads straight to it: its exit goes
    // straight down; a while's decision is the way back's target and leaves down the left. Only a repeat has a
    // backward action: in a while (its way back into its own decision), a break's decision whose other branch is
    // the body's last node is no condition (PUML-162)
    const head = ir.nodes[order.get(edge.to)!];
    const repeat = !(head?.kind === "decision" && head.classifier !== "merge");
    const condition = (id: string) =>
      id !== edge.to && (id === edge.from || (repeat && ir.edges.some((e, i) => i !== back && e.kind === "flow" && e.from === id && e.to === edge.from)));
    const exits = ir.edges.flatMap((e, i) =>
      e.kind === "flow" && own.has(e.from) && !condition(e.from) && !own.has(e.to) && order.get(e.to)! > last ? [i] : [],
    );
    out.push({ back, own, exits });
  });
  // inner loops first: an exit that leaves both is drawn for the one it leaves first
  return out.sort((a, b) => a.own.size - b.own.size);
}

/** Layout-only edges that put what follows a while below its loop, not beside its body (PUML-144): one from the
 * way back's source to each exit's target of a loop whose way back enters a decision. Dropped after layout. */
export function exitHints(ir: RenderIr): IrEdge[] {
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  return loopExits(ir).flatMap(({ back, exits }) => {
    const way = ir.edges[back];
    if (byId.get(way.to)?.kind !== "decision") return [];
    return exits.filter((i) => ir.edges[i].from === way.to).map((i) => ({ from: way.from, to: ir.edges[i].to, kind: "flow" as const }));
  });
}

/** The breaks: a loop's exits from a decision other than the loop's own (a while's test, a repeat's condition). */
export function breaks(ir: RenderIr): Set<number> {
  return new Set(
    loopExits(ir).flatMap(({ back, exits }) => {
      const way = ir.edges[back];
      return exits.filter((i) => {
        const from = ir.edges[i].from;
        return from !== way.to && from !== way.from && ir.nodes.some((n) => n.id === from && n.kind === "decision");
      });
    }),
  );
}

/** How far below a break's decision breakSide's level piece runs at least: clear of the break's label (baseline 13
 * below the vertex, PUML-133's rule). */
const BREAK_LABEL_ROOM = 26;
/** The least a route drops into a node's top after its last level piece: room for its arrowhead. */
const ARROW_ROOM = 12;

/** A break's decision's other branch, as PlantUML draws it once the break takes the bottom vertex (PUML-162): out
 * of the right corner, right, down half way to its node (lower when the break's label needs the room), back over it
 * and down into its top. Half a BACK_GAP out, inside the channel a loop's way back takes on that side. */
export function breakSide(s: Placed, u: Placed): { x: number; y: number }[] {
  const cy = Math.round(s.y + s.h / 2);
  const rx = s.x + s.w + BACK_GAP / 2;
  const ux = Math.round(u.x + u.w / 2);
  // (below the break's label beside its drop, when there is room above the node for an arrowhead: w2:pC on !104)
  const ym = Math.max(Math.round((s.y + s.h + u.y) / 2), Math.min(s.y + s.h + BREAK_LABEL_ROOM, u.y - ARROW_ROOM));
  return [{ x: s.x + s.w, y: cy }, { x: rx, y: cy }, { x: rx, y: ym }, { x: ux, y: ym }, { x: ux, y: u.y }];
}

/**
 * A loop's exits leave down its left (PUML-144), as PlantUML draws them:
 * from their decision's left corner (a box's bottom, then a short drop), left
 * to a channel just outside the loop's own nodes, down to JOIN_GAP above
 * their target and into its top middle. That leaves the loop's right to its
 * way back. A break leaves its decision's bottom vertex instead, a short
 * drop, then left, its decision's other branch out of the right corner
 * (breakSide), as PlantUML draws both (PUML-162). An exit that would cross a
 * node or another edge's route keeps its route, and a break its decision's
 * other branch with it; one into a merge ends level and then down, so the
 * merge's bar takes it (PUML-143). Its label sits beside its first point
 * (PUML-133's rule), a break's beside its drop.
 */
export function exitRoutes(ir: RenderIr, placed: Placed[], routes: Map<number, Route>, skip: Set<number> = new Set()): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const leaves = solid(placed);
  const done = new Set<number>();
  const taken: { x: number; y0: number; y1: number }[] = [];
  const broke = breaks(ir);
  for (const { back, own, exits } of loopExits(ir)) {
    if (skip.has(back)) continue;
    const ownPlaced = leaves.filter((p) => own.has(p.node.id));
    for (const index of exits) {
      if (done.has(index)) continue;
      done.add(index);
      const edge = ir.edges[index];
      const s = byId.get(edge.from);
      const t = byId.get(edge.to);
      if (!s || !t || !routes.has(index)) continue;
      const px = portOf(s, routes.get(index)) ?? Math.round(s.x + s.w / 2);
      const broken = broke.has(index);
      const start =
        s.node.kind === "decision" && !broken
          ? [{ x: s.x, y: Math.round(s.y + s.h / 2) }]
          : [{ x: px, y: s.y + s.h }, { x: px, y: s.y + s.h + JOIN_DROP }];
      const y0 = start[start.length - 1].y;
      const y1 = t.y - JOIN_GAP;
      if (y1 <= y0) continue;
      const inner = taken.filter((c) => c.y0 < y1 && c.y1 > y0).map((c) => c.x - BACK_STEP + BACK_GAP);
      const x = Math.min(s.x, ...ownPlaced.map((p) => p.x), ...inner) - BACK_GAP;
      const tx = Math.round(t.x + t.w / 2);
      const points = [...start, { x, y: y0 }, { x, y: y1 }, { x: tx, y: y1 }, { x: tx, y: t.y }];
      // a break's decision: its other branch out of the right corner, right, down half way, back and into its node
      const rest = broken ? ir.edges.map((e, i) => ({ e, i })).filter(({ e, i }) => e.kind === "flow" && e.from === s.node.id && i !== index && routes.has(i)) : [];
      if (broken && rest.length !== 1) continue;
      const other = rest[0];
      const u = other && byId.get(other.e.to);
      if (other && !u) continue;
      const side = u ? breakSide(s, u) : [];
      // other ways into the same merge meet this one on its bar (joinAtMerges), not across it
      const joins = (i: number) => classifierOf(t.node) === "merge" && ir.edges[i].to === edge.to;
      // (the loop's way back is drawn again after its exits, round them: it doesn't refuse a break's side branch)
      const others = [...routes].filter(([i]) => i !== index && i !== other?.i && !joins(i) && !(broken && i === back)).map(([, r]) => r.points);
      const fits = (pts: { x: number; y: number }[], ends: Placed[]) =>
        pts.every((p, i) => i === 0 || !segmentCrosses(leaves, pts[i - 1].x, pts[i - 1].y, p.x, p.y, ends)) && !others.some((r) => routesCross(pts, r));
      const clear = fits(points, [s, t]) && (!u || (fits(side, [s, u]) && !routesCross(points, side)));
      if (!clear) continue;
      taken.push({ x, y0, y1 });
      const w = (edge.label?.length ?? 0) * LABEL_CHAR_W;
      const label = !edge.label
        ? undefined
        : broken
          ? { x: points[0].x + 6, y: points[0].y + 13, w, h: LABEL_H }
          : { x: points[0].x - 4 - w, y: points[0].y - 4, w, h: LABEL_H };
      routes.set(index, { ...routes.get(index)!, points, label });
      if (other && u) {
        const r = routes.get(other.i)!;
        const ow = (other.e.label?.length ?? 0) * LABEL_CHAR_W;
        routes.set(other.i, { ...r, points: side, label: other.e.label ? { x: side[0].x + 4, y: side[0].y - 4, w: ow, h: LABEL_H } : undefined });
      }
    }
  }
}

/**
 * Room at x0 (PUML-152, PUML-161): every node from x0 on moves right by gap,
 * its label (a port's name) along with it (PUML-155); a bar or a container
 * across x0 stretches over the room. Any other node across x0 refuses it,
 * nothing moved. Gives back what puts the nodes as they were; the caller
 * moves its routes.
 */
export function openGutter(placed: Placed[], x0: number, gap: number): (() => void) | undefined {
  if (placed.some((p) => p.x < x0 && p.x + p.w > x0 && p.node.kind !== "bar" && p.node.kind !== "container")) return undefined;
  const saved = placed.map((p) => ({ x: p.x, w: p.w, label: p.label }));
  for (const p of placed) {
    if (p.x >= x0) {
      p.x += gap;
      if (p.label) p.label = { ...p.label, x: p.label.x + gap };
    } else if (p.x + p.w > x0) p.w += gap;
  }
  return () => placed.forEach((p, k) => Object.assign(p, saved[k].label ? saved[k] : { x: saved[k].x, w: saved[k].w }));
}

/**
 * A loop's exits down its left, then its way back up a side (PUML-141, PUML-144).
 * A loop whose way back finds no side once its exits run down the left (19: the
 * other fork branch takes the right) first gets room there: a gutter just
 * right of it, everything beyond moved right by what its channel needs, a bar
 * or box across the gutter stretched over it (PUML-152). The gutter is kept
 * only when the loop's way back then comes in from the side; otherwise it is
 * undone, and the loop keeps its exits as the layout drew them, its way back
 * taking the left as before.
 */
export function loopRoutes(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  let before = [...routes].map(([i, r]) => [i, { ...r, points: [...r.points] }] as const);
  const run = (skip: Set<number>) => {
    routes.clear();
    for (const [i, r] of before) routes.set(i, { ...r, points: [...r.points] });
    exitRoutes(ir, placed, routes, skip);
    loopBackRoutes(ir, placed, routes);
  };
  run(new Set());
  const fromSide = (i: number) => {
    const p = routes.get(i)?.points ?? [];
    return p.length >= 2 && p[p.length - 2].y === p[p.length - 1].y;
  };
  const stuckLoops = () => loopExits(ir).filter((l) => l.exits.length && routes.has(l.back) && !fromSide(l.back));
  // a loop whose right is taken by what stands beside it (19: the other fork branch) gets room there first: a gutter
  // right of the loop, everything beyond it moved right (PUML-152), a bar or a container across it stretched, and
  // anything else across it refusing it (PUML-155); kept only when the loop then finds its sides
  for (const l of stuckLoops()) {
    const own = solid(placed).filter((p) => l.own.has(p.node.id));
    if (!own.length) continue;
    const x0 = Math.max(...own.map((p) => p.x + p.w));
    const ys = [Math.min(...own.map((p) => p.y)), Math.max(...own.map((p) => p.y + p.h))];
    const beyond = solid(placed).filter((p) => p.x >= x0 && p.y < ys[1] && p.y + p.h > ys[0]);
    if (!beyond.length) continue;
    const gap = Math.ceil(x0 + 2 * BACK_GAP - Math.min(...beyond.map((p) => p.x)));
    if (gap <= 0) continue;
    const undo = openGutter(placed, x0, gap);
    if (!undo) continue;
    const savedBefore = before;
    const shift = (x: number) => (x >= x0 ? x + gap : x);
    before = before.map(([i, r]) => [i, { ...r, points: r.points.map((q) => ({ x: shift(q.x), y: q.y })), label: r.label && { ...r.label, x: shift(r.label.x) } }] as const);
    run(new Set());
    if (fromSide(l.back)) continue;
    undo();
    before = savedBefore;
    run(new Set());
  }
  const stuck = stuckLoops().map((l) => l.back);
  if (stuck.length) run(new Set(stuck));
}

/** Whether two orthogonal routes cross or run along each other; meeting only at an end does not count. */
export function routesCross(a: { x: number; y: number }[], b: { x: number; y: number }[]): boolean {
  const segs = (r: { x: number; y: number }[]) => r.slice(1).map((p, i) => [r[i], p] as const);
  const within = (v: number, p: number, q: number) => v > Math.min(p, q) && v < Math.max(p, q);
  const overlap = (p0: number, p1: number, q0: number, q1: number) => Math.min(Math.max(p0, p1), Math.max(q0, q1)) > Math.max(Math.min(p0, p1), Math.min(q0, q1));
  return segs(a).some(([a0, a1]) =>
    segs(b).some(([b0, b1]) => {
      const av = a0.x === a1.x;
      const bv = b0.x === b1.x;
      if (av !== bv) {
        const [v0, v1, h0, h1] = av ? [a0, a1, b0, b1] : [b0, b1, a0, a1];
        return within(v0.x, h0.x, h1.x) && within(h0.y, v0.y, v1.y);
      }
      // the same direction: an overlap of some length on one line
      return av ? a0.x === b0.x && overlap(a0.y, a1.y, b0.y, b1.y) : a0.y === b0.y && overlap(a0.x, a1.x, b0.x, b1.x);
    }),
  );
}

/** Whether an axis-parallel segment passes through any node but those skipped. */
export function segmentCrosses(leaves: Placed[], x0: number, y0: number, x1: number, y1: number, skip: Placed[]): boolean {
  return leaves.some(
    (p) => !skip.includes(p) && Math.max(x0, x1) > p.x && Math.min(x0, x1) < p.x + p.w && Math.max(y0, y1) > p.y && Math.min(y0, y1) < p.y + p.h,
  );
}

/**
 * What follows a decision comes back to its axis (PUML-149).
 *
 * PlantUML draws an if's or a switch's merge, and what follows a loop's
 * exit, straight under the decision; ELK puts them wherever the branches
 * above leave room, often under one branch. For each decision, inner ones
 * first, the chain that follows (the merge, or the node a loop exits to,
 * and the nodes after it one by one, down to the next one that branches or
 * joins) moves sideways until its first node is centred under the
 * decision. The routes along the chain move with it; a route into or out of
 * it keeps its way and shifts its last (or first) level piece's end, or
 * takes a jog half way when it has none. The move is refused, the chain left
 * where the layout put it, when a moved box would overlap a node or a route,
 * a moved route would cross a node or another route, or a box would leave
 * the container it sits in. A fork's join keeps its place (PUML-150), and
 * an elseif row's merge its own (PUML-131).
 *
 * Straight runs come first, top down (PUML-154): a loop decision's one
 * branch that stays in the loop (a while's body, what follows a break's
 * test; not a repeat's backward action, PUML-151) comes under the decision,
 * and a node with one way in under the node before it when that one has one
 * way out. A run never starts at an if's or a switch's branch; onto its
 * decision it moves the whole if as one block, branches and merge, when the
 * block is closed (PUML-158): the branches keep their corners (PUML-148) and
 * each comes into the merge on its own. A partition laid out on its own (a
 * childless box in this level) moves as a box, the port its way in reaches
 * coming under the decision (PUML-159). With part "runs", called before the loop rules,
 * only the runs move, and the loops' way backs and exits, drawn again after,
 * don't refuse a move. Otherwise the runs go before the merges and exits and
 * again after them, a merge's chain stopping at the next decision.
 */
export function onAxis(ir: RenderIr, placed: Placed[], routes: Map<number, Route>, part: "runs" | "joins" = "joins"): void {
  if (!ir.nodes.some((n) => n.kind === "decision")) return;
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const order = new Map(ir.nodes.map((n, i) => [n.id, i]));
  const back = (e: IrEdge) => (order.get(e.to) ?? 0) <= (order.get(e.from) ?? 0);
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "flow");
  // forward flows by node, built once (w2:p23 on !91)
  const fwdOut = new Map<string, { e: IrEdge; i: number }[]>();
  const fwdIn = new Map<string, { e: IrEdge; i: number }[]>();
  const from = new Map<string, { e: IrEdge; i: number }[]>();
  for (const f of flows) {
    from.set(f.e.from, [...(from.get(f.e.from) ?? []), f]);
    if (back(f.e)) continue;
    fwdOut.set(f.e.from, [...(fwdOut.get(f.e.from) ?? []), f]);
    fwdIn.set(f.e.to, [...(fwdIn.get(f.e.to) ?? []), f]);
  }
  const outOf = (id: string) => fwdOut.get(id) ?? [];
  const inTo = (id: string) => fwdIn.get(id) ?? [];
  /** The nodes a flow from this one reaches going forward, each worked out once. */
  const reached = new Map<string, Set<string>>();
  const reach = (id: string) => {
    let seen = reached.get(id);
    if (seen) return seen;
    seen = new Set<string>();
    const todo = [id];
    while (todo.length) for (const { e } of outOf(todo.pop()!)) if (!seen.has(e.to)) seen.add(e.to), todo.push(e.to);
    reached.set(id, seen);
    return seen;
  };
  const backTouches = new Set(flows.filter(({ e }) => back(e)).flatMap(({ e }) => [e.from, e.to]));
  const backFrom = new Set(flows.filter(({ e }) => back(e)).map(({ e }) => e.from));
  const loops = loopExits(ir);
  // an elseif row's merge sits under the middle of its row, not under its first decision (PUML-131)
  const inRow = new Set(ir.nodes.flatMap((n) => [n.beside, n.before].filter((x): x is string => !!x).concat(n.beside || n.before ? [n.id] : [])));
  const heads: { d: string; head: string }[] = [];
  for (const d of [...ir.nodes].reverse()) {
    if (d.kind !== "decision" || d.classifier === "merge" || inRow.has(d.id)) continue;
    const ways = from.get(d.id) ?? [];
    // a loop's decision: a way back in or out, or a branch straight to a way back's source (a repeat's backward)
    const loop = backTouches.has(d.id) || ways.some(({ e }) => backFrom.has(e.to));
    if (loop) {
      // a loop's decision: the node its exit leads to (the one outside the loop)
      const own = new Set(loops.filter((l) => l.own.has(d.id)).flatMap((l) => [...l.own]));
      const exit = ways.filter(({ e }) => !back(e) && !own.has(e.to));
      if (exit.length === 1) heads.push({ d: d.id, head: exit[0].e.to });
      continue;
    }
    // an if or a switch: the first node every branch that goes on reaches, when it is a merge
    const live = ways.map(({ e }) => new Set([e.to, ...reach(e.to)])).filter((s) => s.size > 0);
    if (live.length < 2) continue;
    const common = [...live[0]].filter((id) => live.every((s) => s.has(id))).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    const m = common.find((id) => ir.nodes[order.get(id)!].classifier === "merge");
    if (m && m === common[0]) heads.push({ d: d.id, head: m });
    // a lone survivor already told to come back under its decision (PUML-135)
    else for (const n of ir.nodes) if (n.under === d.id) heads.push({ d: d.id, head: n.id });
  }
  // first, top down, the straight runs (PUML-154): a while's body under its decision, and a node with one way in
  // under the node before it when that one has one way out; then the merges and exits above, inner ones first
  // an if's or a switch's decision: not a loop's (a way back in or out, a branch straight to a way back's source, as
  // above, or a branch out of the loop)
  const exitFrom = new Set(loops.flatMap((l) => l.exits.map((i) => ir.edges[i].from)));
  const ifLike = (n: RenderIr["nodes"][number] | undefined) =>
    !!n && n.kind === "decision" && n.classifier !== "merge" && !backTouches.has(n.id) && !exitFrom.has(n.id) && !outOf(n.id).some(({ e }) => backFrom.has(e.to));
  // an if's block: its decision, every node on its branches up to the merge where they all meet, and that merge; only
  // when closed (nothing comes in from, or leads out to, anything else) and all in one container
  const blockOf = (d: string): string[] | undefined => {
    const ways = outOf(d);
    const live = ways.map(({ e }) => new Set([e.to, ...reach(e.to)]));
    if (live.length < 2) return undefined;
    const m = [...live[0]].filter((id) => live.every((s) => s.has(id))).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))[0];
    if (!m || ir.nodes[order.get(m)!].classifier !== "merge") return undefined;
    const ids = new Set([d]);
    const todo = ways.map(({ e }) => e.to);
    while (todo.length) {
      const id = todo.pop()!;
      if (ids.has(id)) continue;
      ids.add(id);
      if (ids.size > ir.nodes.length) return undefined;
      if (id !== m) for (const { e } of outOf(id)) todo.push(e.to);
    }
    const parent = ir.nodes[order.get(d)!].parent;
    for (const id of ids) {
      const n = ir.nodes[order.get(id)!];
      if (n.parent !== parent || n.kind === "container" || n.kind === "bar" || !byId.has(id)) return undefined;
      const ins = flows.filter(({ e }) => e.to === id).map(({ e }) => e.from);
      const outs = flows.filter(({ e }) => e.from === id).map(({ e }) => e.to);
      if (id !== d && ins.some((f) => !ids.has(f))) return undefined;
      // (a way back out of a branch makes the decision a loop's, not an if's: kept as a guard)
      if (id !== m && outs.some((t) => !ids.has(t))) return undefined;
    }
    return [...ids];
  };
  const runs: { d: string; head: string }[] = [];
  for (const a of ir.nodes) {
    if (inRow.has(a.id) || a.kind === "bar" || a.kind === "container") continue;
    const outs = outOf(a.id);
    if (a.kind === "decision" && a.classifier !== "merge") {
      // a loop's decision: its one branch that stays in the loop (a while's body, what follows a break's test), not
      // a repeat's backward action (beside the loop, PUML-151)
      if (ifLike(a)) continue;
      const own = new Set(loops.filter((l) => l.own.has(a.id)).flatMap((l) => [...l.own]));
      const beside = (id: string) => flows.some(({ e }) => back(e) && e.from === id && e.to !== a.id);
      const body = outs.filter(({ e }) => !back(e) && own.has(e.to) && !beside(e.to));
      if (body.length === 1) runs.push({ d: a.id, head: body[0].e.to });
      continue;
    }
    if (outs.length !== 1) continue;
    // never from a branch of an if or a switch: its branches keep their corners and each comes into the merge on its own
    const from = inTo(a.id).map(({ e }) => ir.nodes[order.get(e.from) ?? -1]);
    if (from.some(ifLike)) continue;
    const b = ir.nodes[order.get(outs[0].e.to) ?? -1];
    // a lone survivor comes back under its decision instead (PUML-135)
    if (!b || b.under || inRow.has(b.id) || b.kind === "bar" || b.kind === "container" || inTo(b.id).length !== 1) continue;
    runs.push({ d: a.id, head: b.id });
  }
  // the runs alone before the loop rules; again, with the merges and exits, after them, for those the loops' routes
  // let through only once drawn
  if (part === "runs") heads.splice(0, heads.length, ...runs);
  // (and once more after the merges, which take a chain only down to the next decision: PUML-154, 21's ¿Falla?)
  else heads.splice(0, heads.length, ...runs, ...heads, ...runs);
  // before the loop rules, their way backs and exits are still as the layout drew them and get drawn again: they
  // don't refuse a move
  const redrawn = new Set(part === "runs" ? loops.flatMap((l) => [l.back, ...l.exits]) : []);
  const leaves = () => placed.filter((p) => p.node.kind !== "container");
  for (const { d, head } of heads) {
    const dp = byId.get(d);
    const hp = byId.get(head);
    // a partition laid out on its own (a childless box here, PUML-153) moves as a box; its insides follow it (PUML-159)
    const box = (p: Placed) => p.node.kind === "container" && !placed.some((q) => q.node.parent === p.node.id);
    if (!dp || !hp || hp.node.parent !== dp.node.parent || (hp.node.kind === "container" && !box(hp)) || hp.node.kind === "bar") continue;
    // (a partition's way in comes to the port its insides line up with: that port comes under the decision)
    const port = box(hp) ? flows.find(({ e, i }) => e.from === d && e.to === head && routes.has(i)) : undefined;
    const ax = port ? routes.get(port.i)!.points.at(-1)!.x : hp.x + hp.w / 2;
    const dx = Math.round(dp.x + dp.w / 2 - ax);
    if (Math.abs(dx) < 1) continue;
    // the chain: the head, then each next node with one way in and one way out, in the same container; an if's or a
    // switch's decision takes its whole block along, branches and merge (PUML-158), or nothing
    const block = ifLike(hp.node) ? blockOf(hp.node.id) : undefined;
    if (ifLike(hp.node) && !block) continue;
    const chain = block ? block.map((id) => byId.get(id)!) : [hp];
    for (; !block; ) {
      const last = chain[chain.length - 1];
      const out = outOf(last.node.id);
      if (out.length !== 1) break;
      const next = byId.get(out[0].e.to);
      if (!next || next.node.kind === "container" || next.node.parent !== hp.node.parent || inTo(next.node.id).length !== 1) break;
      if (next.node.kind === "decision" || next.node.kind === "bar" || chain.includes(next)) break;
      chain.push(next);
    }
    const ids = new Set(chain.map((p) => p.node.id));
    const attempt = (): "done" | "overlap" | "refused" => {
      const moved = chain.map((p) => ({ ...p, x: p.x + dx }));
      const next = new Map<number, Route>();
      const shift = (pts: { x: number; y: number }[]) => pts.map((q) => ({ x: q.x + dx, y: q.y }));
      let ok = true;
      for (const [i, r] of routes) {
        const e = ir.edges[i];
        const inner = ids.has(e.from) && ids.has(e.to);
        const into = !ids.has(e.from) && ids.has(e.to);
        const outof = ids.has(e.from) && !ids.has(e.to);
        if (!inner && !into && !outof) continue;
        const pts = r.points.map((q) => ({ ...q }));
        const n = pts.length;
        if (inner) {
          next.set(i, { ...r, points: shift(pts), label: r.label && { ...r.label, x: r.label.x + dx } });
          continue;
        }
        if (n < 2) continue;
        if (into) {
          // straight down from the decision's bottom vertex when the route leaves that edge: the head now sits under it
          const cxd = Math.round(dp.x + dp.w / 2);
          if (e.from === d && pts[0].y === dp.y + dp.h && Math.round(ax + dx) === cxd) {
            next.set(i, { ...r, points: [{ x: cxd, y: pts[0].y }, { x: cxd, y: pts[n - 1].y }], label: r.label && { ...r.label, x: cxd + 6 } });
            continue;
          }
          // re-end: the last level piece's end and the way down move; a straight route takes a jog half way
          if (n >= 3 && pts[n - 2].x === pts[n - 1].x && pts[n - 3].y === pts[n - 2].y) {
            pts[n - 2].x += dx;
            pts[n - 1].x += dx;
            next.set(i, { ...r, points: pts });
          } else if (pts[n - 2].x === pts[n - 1].x) {
            const a = pts[n - 2];
            const b = pts[n - 1];
            const mid = Math.round((a.y + b.y) / 2);
            next.set(i, { ...r, points: [...pts.slice(0, n - 1), { x: a.x, y: mid }, { x: b.x + dx, y: mid }, { x: b.x + dx, y: b.y }] });
          } else if (pts[n - 2].y === pts[n - 1].y) {
            // in by a side: the level piece reaches further or less far
            pts[n - 1].x += dx;
            next.set(i, { ...r, points: pts });
          } else ok = false;
        } else {
          if (n >= 3 && pts[0].x === pts[1].x && pts[1].y === pts[2].y) {
            pts[0].x += dx;
            pts[1].x += dx;
            next.set(i, { ...r, points: pts, label: r.label && { ...r.label, x: r.label.x + dx } });
          } else if (pts[0].x === pts[1].x) {
            const a = pts[0];
            const b = pts[1];
            const mid = Math.round((a.y + b.y) / 2);
            next.set(i, { ...r, points: [{ x: a.x + dx, y: a.y }, { x: a.x + dx, y: mid }, { x: b.x, y: mid }, ...pts.slice(1)], label: r.label && { ...r.label, x: r.label.x + dx } });
          } else if (pts[0].y === pts[1].y) {
            // out by a side: the level piece starts further or less far
            pts[0].x += dx;
            next.set(i, { ...r, points: pts, label: r.label && { ...r.label, x: r.label.x + dx } });
          } else ok = false;
        }
      }
      if (!ok) return "refused";
      // refused when it would collide, or leave its container
      const rest = leaves().filter((p) => !ids.has(p.node.id));
      const all = [...rest, ...moved];
      const at = new Map(all.map((p) => [p.node.id, p]));
      const overlap = (a: Placed, b: Placed) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      if (moved.some((m) => rest.some((o) => overlap(m, o)))) return "overlap";
      const parent = hp.node.parent ? byId.get(hp.node.parent) : undefined;
      if (parent && moved.some((m) => m.x < parent.x || m.x + m.w > parent.x + parent.w)) return "refused";
      const after = new Map(routes);
      for (const [i, r] of next) after.set(i, r);
      const crosses = [...next].some(([i, r]) => {
        if (redrawn.has(i)) return false;
        const e = ir.edges[i];
        const ends = [at.get(e.from), at.get(e.to)].filter((p): p is Placed => !!p);
        return (
          r.points.some((q, k) => k > 0 && segmentCrosses(all, r.points[k - 1].x, r.points[k - 1].y, q.x, q.y, ends)) ||
          [...after].some(([j, o]) => j !== i && !redrawn.has(j) && !(ir.edges[j].to === ir.edges[i].to && ir.edges[j].to === head) && routesCross(r.points, o.points))
        );
      });
      if (crosses) return "refused";
      // and no other route runs through a moved box
      const through = [...routes].some(([i, r]) => {
        if (next.has(i) || redrawn.has(i)) return false;
        const e = ir.edges[i];
        const hit = moved.filter((m) => m.node.id !== e.from && m.node.id !== e.to);
        return r.points.some((q, k) => k > 0 && segmentCrosses(hit, r.points[k - 1].x, r.points[k - 1].y, q.x, q.y, []));
      });
      if (through) return "refused";
      for (const m of moved) Object.assign(byId.get(m.node.id)!, { x: m.x });
      for (const [i, r] of next) routes.set(i, r);
      return "done";
    };
    if (attempt() !== "overlap" || !block || dx <= 0 || part !== "runs") continue;
    // an if block that would land on what stands right of it (19's ¿A? on the other fork branch) gets room there: a
    // gutter at the first node it would hit, everything from there moved right, a bar or a container across it
    // stretched, anything else across it refusing it; undone when the move is still refused (PUML-161)
    const landed = chain.map((p) => ({ ...p, x: p.x + dx }));
    const hit = (a: Placed, b: Placed) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    // the gutter opens at the first node right of the block, on its rows, the block would come to
    const right = Math.max(...chain.map((p) => p.x + p.w));
    const [top, bottom] = [Math.min(...chain.map((p) => p.y)), Math.max(...chain.map((p) => p.y + p.h))];
    if (!leaves().some((o) => !ids.has(o.node.id) && landed.some((m) => hit(m, o)) && o.x >= right)) continue;
    const cut = Math.min(...leaves().filter((o) => !ids.has(o.node.id) && o.x >= right && o.y < bottom && o.y + o.h > top).map((o) => o.x));
    const gap = Math.ceil(Math.max(...landed.map((m) => m.x + m.w)) + 2 * BACK_GAP - cut);
    const undo = openGutter(placed, cut, gap);
    if (!undo) continue;
    const savedRoutes = new Map(routes);
    const out = (x: number) => (x >= cut ? x + gap : x);
    for (const [i, r] of routes) routes.set(i, { ...r, points: r.points.map((q) => ({ x: out(q.x), y: q.y })), label: r.label && { ...r.label, x: out(r.label.x) } });
    if (attempt() === "done") continue;
    undo();
    routes.clear();
    for (const [i, r] of savedRoutes) routes.set(i, r);
  }
}

/**
 * A repeat's backward action sits on its way back, right of the loop (PUML-151).
 *
 * The layout put it on the rows below the repeat's condition, beside what
 * follows the loop, with the way back climbing from under it on a far
 * channel. PlantUML draws it right of the loop, between the condition and
 * the loop's top. For a loop whose way back starts at an action with one way
 * in, from a decision, and goes back to the repeat's top (a while's body goes
 * back to its own decision and is left alone), the action moves just right of
 * the loop's other nodes, its middle half way between the top's and the
 * decision's. The branch into it leaves the decision's right corner, level,
 * then up into it; the way back goes up from it and level into the top's right
 * side. Refused, the action and its routes left as they were, when its new box
 * would overlap a node or either route would cross a node or another route.
 */
export function backwardBeside(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  if (!ir.nodes.some((n) => n.kind === "decision")) return;
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const order = new Map(ir.nodes.map((n, i) => [n.id, i]));
  for (const { back, own } of loopExits(ir)) {
    const way = ir.edges[back];
    const b = byId.get(way.from);
    const entry = byId.get(way.to);
    if (!b || !entry || b.node.kind !== "action") continue;
    // the backward action: reached from the repeat's condition only, and leading back to the loop's top
    const ins = ir.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "flow" && e.to === b.node.id);
    if (ins.length !== 1) continue;
    const d = byId.get(ins[0].e.from);
    // a while's body leads back to its own decision; a backward action leads back to the repeat's top
    if (!d || d.node.kind !== "decision" || way.to === d.node.id || (order.get(d.node.id) ?? 0) > (order.get(b.node.id) ?? 0)) continue;
    const loop = placed.filter((p) => own.has(p.node.id) && p !== b && p.node.kind !== "container");
    // nothing else in the loop to sit beside: not reached today, the decision being one of the loop's own and
    // placed, but Math.max of nothing is -Infinity (w2:pC on !94)
    if (loop.length === 0) continue;
    const right = Math.max(...loop.map((p) => p.x + p.w));
    const ey = Math.round(entry.y + entry.h / 2);
    const dy = Math.round(d.y + d.h / 2);
    const moved = { ...b, x: right + BACK_GAP, y: Math.round((ey + dy) / 2 - b.h / 2) };
    const bx = Math.round(moved.x + moved.w / 2);
    const into = [{ x: d.x + d.w, y: dy }, { x: bx, y: dy }, { x: bx, y: moved.y + moved.h }];
    const up = [{ x: bx, y: moved.y }, { x: bx, y: ey }, { x: entry.x + entry.w, y: ey }];
    const leaves = solid(placed).filter((p) => p !== b);
    const hits = (pts: { x: number; y: number }[], ends: Placed[]) =>
      pts.some((q, k) => k > 0 && segmentCrosses(leaves, pts[k - 1].x, pts[k - 1].y, q.x, q.y, ends));
    const overlap = leaves.some((o) => o.x < moved.x + moved.w && moved.x < o.x + o.w && o.y < moved.y + moved.h && moved.y < o.y + o.h);
    const others = [...routes].filter(([i]) => i !== back && i !== ins[0].i).map(([, r]) => r.points);
    if (overlap || hits(into, [d]) || hits(up, [entry]) || others.some((r) => routesCross(into, r) || routesCross(up, r))) continue;
    Object.assign(b, { x: moved.x, y: moved.y });
    const label = ins[0].e.label;
    const w = (label?.length ?? 0) * LABEL_CHAR_W;
    routes.set(ins[0].i, { ...routes.get(ins[0].i)!, points: into, label: label ? { x: d.x + d.w + 4, y: dy - 4, w, h: LABEL_H } : undefined });
    // the way back keeps its label, beside its first point as loopBackRoutes puts it (w2:p23 on !94)
    const text = way.label;
    const wb = (text?.length ?? 0) * LABEL_CHAR_W;
    routes.set(back, { ...routes.get(back)!, points: up, label: text ? { x: bx + 4, y: moved.y - 4, w: wb, h: LABEL_H } : undefined });
  }
}

/** How far a spanning bar reaches past its outermost branch (PUML-150). */
const BAR_PAD = 12;

/**
 * A fork, join or split bar spans its branches, each dropping straight (PUML-150).
 *
 * Every bar is laid out 120 px wide, narrower than its branches, so the outer
 * ones left from its ends and kinked sideways to their node. PlantUML
 * stretches the bar across them. For each bar with two or more branches on
 * one side (below a fork or split, above a join), the bar widens to span the
 * centres of its branch nodes and the end of its one route on the other side,
 * plus BAR_PAD at each end (none for a split, whose line ends at its outer
 * branches, PUML-167), and each branch becomes one vertical piece between
 * the bar and its node's centre; a decision's way into a join keeps its own
 * route, the bar reaching its end, and a join reached only that way keeps
 * its bar, unless it leaves the decision's bottom vertex, where it drops
 * straight like any node's (PUML-163). The one route on the other side drops straight from (or into)
 * its node when it meets the node's bottom (or top) where the bar so spanned
 * already reaches; the bar never widens for it (PUML-156). The nodes keep
 * their places. Refused, the bar
 * and its routes left as the layout made them, when the widened bar would
 * overlap a node or a new piece would pass through a node or cross a route.
 */
export function spanBars(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const leaves = placed.filter((p) => p.node.kind !== "container");
  for (const bar of placed) {
    if (bar.node.kind !== "bar") continue;
    const cx = (p: Placed) => Math.round(p.x + p.w / 2);
    const outs = ir.edges.flatMap((e, i) => (e.kind === "flow" && e.from === bar.node.id && routes.has(i) ? [i] : []));
    const ins = ir.edges.flatMap((e, i) => (e.kind === "flow" && e.to === bar.node.id && routes.has(i) ? [i] : []));
    // the side with the branches: below a fork or split, above a join (whichever has more than one)
    const below = outs.length > 1;
    const branches = below ? outs : ins;
    if (branches.length < 2) {
      widenToFork(ir, placed, routes, bar);
      continue;
    }
    const otherIds = below ? ins : outs;
    const others = otherIds.map((i) => routes.get(i)!);
    const ends = branches.map((i) => byId.get(below ? ir.edges[i].to : ir.edges[i].from)!);
    if (ends.some((p) => !p || (below ? p.y < bar.y + bar.h : p.y + p.h > bar.y))) continue;
    // a decision's branch keeps its own route: straightened to the centre it would leave the bottom vertex beside
    // the decision's other branch (19's ¿Más? 'no' beside 'sí', w2:p23 on !92); the bar only reaches its end
    // (one that leaves the decision's bottom vertex, as a repeat's 'no' does, drops straight like any node's: 19's
    // ¿Fallo?, PUML-163)
    const vertex = (i: number, p: Placed) => {
      const first = routes.get(i)!.points[0];
      return first.y === p.y + p.h && first.x === cx(p);
    };
    const own = branches.map((i, k) => !below && ends[k].node.kind === "decision" && !vertex(i, ends[k]));
    const barEnd = (i: number) => {
      const pts = routes.get(i)!.points;
      return below ? pts[0].x : pts[pts.length - 1].x;
    };
    const xs = branches.map((i, k) => (own[k] ? barEnd(i) : cx(ends[k])));
    const ownXs = others.map((r) => (below ? r.points[r.points.length - 1].x : r.points[0].x));
    // the one route on the other side drops straight from (or into) its node when it meets the node on its bottom (or
    // top) within the bar as its branches span it (PUML-156: 00's ¿Cambió? 'no' into the fork); the bar never widens
    // for it (17's Seguir, beyond the branches, keeps its jog, as in PlantUML)
    const lo = Math.min(...xs, ...ownXs) - BAR_PAD;
    const hi = Math.max(...xs, ...ownXs) + BAR_PAD;
    const straight = otherIds.map((i) => {
      const r = routes.get(i)!;
      const n = byId.get(below ? ir.edges[i].from : ir.edges[i].to);
      const pe = below ? r.points[0] : r.points[r.points.length - 1];
      return !!n && r.points.length > 2 && pe.y === (below ? n.y + n.h : n.y) && pe.x > lo && pe.x < hi ? pe : undefined;
    });
    // the bar reaches a straightened route where it now lands, not where it landed (w2:pC on !98)
    const otherXs = ownXs.map((x, k) => straight[k]?.x ?? x);
    // nothing to straighten: the bar stays as it was
    if (own.every(Boolean)) continue;
    // a split's line ends at its outer branches, as PlantUML draws it; a fork's bar overhangs them (PUML-167)
    const pad = bar.node.classifier === "split" ? 0 : BAR_PAD;
    const x0 = Math.min(...xs, ...otherXs) - pad;
    const x1 = Math.max(...xs, ...otherXs) + pad;
    const next = new Map<number, Route>();
    branches.forEach((i, k) => {
      if (own[k]) return;
      const p = ends[k];
      const x = xs[k];
      const points = below ? [{ x, y: bar.y + bar.h }, { x, y: p.y }] : [{ x, y: p.y + p.h }, { x, y: bar.y }];
      const r = routes.get(i)!;
      next.set(i, { ...r, points, label: r.label && { ...r.label, x: x + 6, y: points[0].y + 13 } });
    });
    otherIds.forEach((i, k) => {
      const pe = straight[k];
      if (!pe) return;
      const r = routes.get(i)!;
      const points = below ? [pe, { x: pe.x, y: bar.y }] : [{ x: pe.x, y: bar.y + bar.h }, pe];
      next.set(i, { ...r, points, label: r.label && { ...r.label, x: pe.x + 6, y: points[0].y + 13 } });
    });
    const wide = { ...bar, x: x0, w: x1 - x0 };
    const fine =
      !leaves.some((o) => o !== bar && !ends.includes(o) && o.x < wide.x + wide.w && wide.x < o.x + o.w && o.y < wide.y + wide.h && wide.y < o.y + o.h) &&
      [...next].every(([i, r]) => !segmentCrosses(leaves, r.points[0].x, r.points[0].y, r.points[1].x, r.points[1].y, [bar, ...ends]) && ![...routes].some(([j, o]) => j !== i && !next.has(j) && routesCross(r.points, o.points)));
    if (!fine) continue;
    Object.assign(bar, { x: wide.x, w: wide.w });
    for (const [i, r] of next) routes.set(i, r);
  }
}

/**
 * A branch out of a decision's side corner goes level to its node's centre,
 * then straight down into its top, as PlantUML draws it (PUML-164). The
 * layout, and the moves after it (onAxis's blocks, PUML-158/161), could leave
 * it level past the centre, down, and back in a jog (10's ¿Bloqueada? 'no',
 * 19's ¿A? 'no'). Only when the node's centre lies beyond that corner, below
 * it; refused, the route kept, when the new one would pass through a node or
 * cross another route. The corner's label stays where it is.
 */
export function cornerLevel(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const leaves = placed.filter((p) => p.node.kind !== "container");
  for (const [i, r] of routes) {
    const e = ir.edges[i];
    const d = byId.get(e.from);
    const u = byId.get(e.to);
    if (e.kind !== "flow" || !d || !u || d.node.kind !== "decision" || r.points.length < 4) continue;
    const [first] = r.points;
    const last = r.points[r.points.length - 1];
    const cy = Math.round(d.y + d.h / 2);
    const ux = Math.round(u.x + u.w / 2);
    if (first.y !== cy || last.y !== u.y || last.x !== ux || u.y <= cy) continue;
    const east = first.x === d.x + d.w;
    const west = first.x === d.x;
    if (!(east && ux > first.x) && !(west && ux < first.x)) continue;
    const points = [first, { x: ux, y: cy }, { x: ux, y: u.y }];
    const clear =
      points.every((q, k) => k === 0 || !segmentCrosses(leaves, points[k - 1].x, points[k - 1].y, q.x, q.y, [d, u])) &&
      ![...routes].some(([j, o]) => j !== i && routesCross(points, o.points));
    if (clear) routes.set(i, { ...r, points });
  }
}

/**
 * A join that fewer of its fork's branches reach than the fork has (a
 * detached or killed branch ends on its own) is drawn as wide as its fork, as
 * PlantUML draws it (PUML-170, 17's Lanzar en segundo plano): its fork is the
 * bar its one way in leads back to, node by node while each has one way in
 * and one out. Refused, the join left as it was, when the widened join would
 * overlap a node or its way in would no longer reach it.
 */
export function widenToFork(ir: RenderIr, placed: Placed[], routes: Map<number, Route>, join: Placed): void {
  if (join.node.classifier !== "join") return;
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e, i }) => e.kind === "flow" && routes.has(i));
  const ins = flows.filter(({ e }) => e.to === join.node.id);
  if (ins.length !== 1) return;
  let at = byId.get(ins[0].e.from);
  const seen = new Set<Placed>();
  while (at && at.node.kind !== "bar" && !seen.has(at)) {
    seen.add(at);
    const back = flows.filter(({ e }) => e.to === at!.node.id);
    const on = flows.filter(({ e }) => e.from === at!.node.id);
    if (back.length !== 1 || on.length !== 1) return;
    at = byId.get(back[0].e.from);
  }
  const fork = at;
  if (!fork || fork.node.classifier !== "fork" || fork.node.parent !== join.node.parent) return;
  if (flows.filter(({ e }) => e.from === fork.node.id).length <= ins.length) return;
  const x0 = fork.x;
  const x1 = fork.x + fork.w;
  const wide = { ...join, x: x0, w: x1 - x0 };
  const overlap = (a: Placed, b: Placed) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  if (placed.some((p) => p !== join && p.node.kind !== "container" && overlap(wide, p))) return;
  const end = routes.get(ins[0].i)!.points.at(-1)!;
  if (end.x <= x0 || end.x >= x1) return;
  join.x = x0;
  join.w = x1 - x0;
}

/**
 * A bar's one way in (a fork's, a split's) or out (a join's) comes to its
 * centre, as PlantUML draws it (PUML-165): the straight chain on that side
 * (actions, with the start above or the end below, one way in and one out)
 * moves sideways until its first node is centred on the bar, the way between
 * them one vertical piece. A route from beyond the chain keeps its way and
 * takes a jog half way into (or out of) the chain's far node. Refused, all
 * left as it was, when a moved box would overlap a node or a new route would
 * pass through a node or cross another route.
 */
export function barAxis(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e, i }) => e.kind === "flow" && routes.has(i));
  const leaves = placed.filter((p) => p.node.kind !== "container");
  for (const bar of placed) {
    if (bar.node.kind !== "bar") continue;
    const ins = flows.filter(({ e }) => e.to === bar.node.id);
    const outs = flows.filter(({ e }) => e.from === bar.node.id);
    const up = outs.length > 1 && ins.length === 1;
    // a join reached by one branch (the others detached) too, once widenToFork has drawn it fork-wide (PUML-170)
    const down = (ins.length > 1 || bar.node.classifier === "join") && outs.length === 1;
    if (!up && !down) continue;
    // the chain: from the bar's one way on that side, node by node while each has one way in and one out
    const chain: Placed[] = [];
    let link = up ? ins[0] : outs[0];
    for (;;) {
      const n = byId.get(up ? link.e.from : link.e.to);
      if (!n || chain.includes(n) || n.node.parent !== bar.node.parent) break;
      const kind = n.node.kind;
      if (kind !== "action" && kind !== (up ? "start" : "end")) break;
      const back = flows.filter(({ e }) => (up ? e.from : e.to) === n.node.id);
      if (back.length !== 1) break;
      chain.push(n);
      const on = flows.filter(({ e }) => (up ? e.to : e.from) === n.node.id);
      if (on.length !== 1) break;
      link = on[0];
    }
    if (!chain.length) continue;
    const cx = Math.round(bar.x + bar.w / 2);
    const dx = cx - Math.round(chain[0].x + chain[0].w / 2);
    if (!dx) continue;
    const ids = new Set(chain.map((p) => p.node.id));
    const next = new Map<number, Route>();
    // a route from beyond the chain that meets it from the side can't take the jog: the whole move is refused, so
    // nothing is left at the old place (w2:pC on !107)
    let ok = true;
    for (const { e, i } of flows) {
      const r = routes.get(i)!;
      const a = ids.has(e.from);
      const b = ids.has(e.to);
      if (!a && !b) continue;
      const pts = r.points.map((q) => ({ ...q }));
      const n = pts.length;
      if (a && b) next.set(i, { ...r, points: pts.map((q) => ({ ...q, x: q.x + dx })), label: r.label && { ...r.label, x: r.label.x + dx } });
      else if (e.from === bar.node.id || e.to === bar.node.id) {
        const first = chain[0];
        const points = up ? [{ x: cx, y: first.y + first.h }, { x: cx, y: bar.y }] : [{ x: cx, y: bar.y + bar.h }, { x: cx, y: first.y }];
        next.set(i, { ...r, points, label: r.label && { ...r.label, x: cx + 6 } });
      } else if (b) {
        // from beyond the chain into its far node: a jog half way down its last vertical piece
        const p0 = pts[n - 2];
        const p1 = pts[n - 1];
        if (p0.x !== p1.x) {
          ok = false;
          break;
        }
        const ym = Math.round((p0.y + p1.y) / 2);
        next.set(i, { ...r, points: [...pts.slice(0, n - 1), { x: p0.x, y: ym }, { x: p1.x + dx, y: ym }, { x: p1.x + dx, y: p1.y }] });
      } else {
        const p0 = pts[0];
        const p1 = pts[1];
        if (p0.x !== p1.x) {
          ok = false;
          break;
        }
        const ym = Math.round((p0.y + p1.y) / 2);
        next.set(i, { ...r, points: [{ x: p0.x + dx, y: p0.y }, { x: p0.x + dx, y: ym }, { x: p1.x, y: ym }, ...pts.slice(1)], label: r.label && { ...r.label, x: r.label.x + dx } });
      }
    }
    if (!ok) continue;
    const moved = chain.map((p) => ({ ...p, x: p.x + dx }));
    const rest = leaves.filter((p) => !ids.has(p.node.id));
    const all = [...rest, ...moved];
    const at = new Map(all.map((p) => [p.node.id, p]));
    const overlap = (a: Placed, b: Placed) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    if (moved.some((m) => rest.some((o) => overlap(m, o)))) continue;
    const after = new Map(routes);
    for (const [i, r] of next) after.set(i, r);
    const bad = [...after].some(([i, r]) => {
      const e = ir.edges[i];
      const ends = [at.get(e.from), at.get(e.to)].filter((p): p is Placed => !!p);
      return (
        r.points.some((q, k) => k > 0 && segmentCrosses(all, r.points[k - 1].x, r.points[k - 1].y, q.x, q.y, ends)) ||
        (next.has(i) && [...after].some(([j, o]) => j !== i && ir.edges[j].to !== e.to && ir.edges[j].from !== e.from && routesCross(r.points, o.points)))
      );
    });
    if (bad) continue;
    for (const m of moved) Object.assign(byId.get(m.node.id)!, { x: m.x });
    for (const [i, r] of next) routes.set(i, r);
  }
}

/**
 * A fork's one way in that barAxis could not bring to the bar's centre, its
 * chain staying where it is, still meets the bar at its centre, as PlantUML
 * draws it (PUML-168, 17's Seguir): a way whose last pieces are level then
 * down into the bar takes its level piece on to the centre, the drop there.
 * Refused, the route left as it was, when the new route would pass through a
 * node or cross another route.
 */
export function barLanding(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const leaves = placed.filter((p) => p.node.kind !== "container");
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e, i }) => e.kind === "flow" && routes.has(i));
  for (const bar of placed) {
    if (bar.node.kind !== "bar") continue;
    const ins = flows.filter(({ e }) => e.to === bar.node.id);
    const outs = flows.filter(({ e }) => e.from === bar.node.id);
    if (outs.length < 2 || ins.length !== 1) continue;
    const { e, i } = ins[0];
    const r = routes.get(i)!;
    const cx = Math.round(bar.x + bar.w / 2);
    const pts = r.points.map((q) => ({ ...q }));
    const n = pts.length;
    if (n < 3) continue;
    const [a, b, c] = [pts[n - 3], pts[n - 2], pts[n - 1]];
    if (c.x === cx || b.x !== c.x || a.y !== b.y) continue;
    b.x = cx;
    c.x = cx;
    const ends = [byId.get(e.from), byId.get(e.to)].filter((p): p is Placed => !!p);
    const bad =
      pts.some((q, k) => k > 0 && segmentCrosses(leaves, pts[k - 1].x, pts[k - 1].y, q.x, q.y, ends)) ||
      [...routes].some(([j, o]) => j !== i && ir.edges[j].to !== e.to && ir.edges[j].from !== e.from && routesCross(pts, o.points));
    if (!bad) routes.set(i, { ...r, points: pts });
  }
}

/** The least gap rowAxis leaves between two branch nodes of an elseif row. */
const ROW_GAP = 12;

/**
 * An elseif row's branches drop as PlantUML draws them (PUML-157): each row
 * decision's first branch straight from its bottom vertex to its node, moved
 * under it, and the row's last decision's else out of its right corner,
 * level, then down into its node. A node the move would run into, further
 * along the row, moves right to keep the gap it had. Refused, all left as
 * the layout made it, when a moved box would overlap another node or a new
 * route would cross a node or another route. Then the merge the row's
 * branches all meet at, with the straight chain after it, comes under the
 * middle of the row (PUML-160), as PlantUML's bar drops from its middle;
 * refused on its own the same way, or when the merge has a way in from
 * anything but the row's branches.
 */
export function rowAxis(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const row = ir.nodes.filter((n) => n.kind === "decision" && n.classifier !== "merge" && (n.beside || ir.nodes.some((m) => m.beside === n.id)));
  if (!row.length) return;
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const inRow = new Set(row.map((n) => n.id));
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "flow");
  const branches = (d: string) => flows.filter(({ e, i }) => e.from === d && !inRow.has(e.to) && routes.has(i));
  const saved = new Map(placed.map((p) => [p, p.x]));
  const savedRoutes = new Map(routes);
  const shift = (p: Placed, dx: number) => {
    p.x += dx;
    // its way out leaves its bottom where it now stands: the vertical piece moves with it
    for (const { e, i } of flows) {
      if (e.from !== p.node.id) continue;
      const r = routes.get(i)!;
      const x0 = r.points[0].x;
      const pts = r.points.map((q) => ({ ...q }));
      const n = pts.length;
      let k = 0;
      for (; k < n - 1 && pts[k].x === x0; k++) pts[k].x += dx;
      // straight down into the next node: its end stays, a jog half way
      if (k === n - 1 && pts[n - 1].x === x0) {
        const ym = Math.round((pts[0].y + pts[n - 1].y) / 2);
        pts.splice(1, n - 2, { x: x0 + dx, y: ym }, { x: x0, y: ym });
      }
      routes.set(i, { ...r, points: pts });
    }
  };
  const decisions = row.map((n) => byId.get(n.id)!).filter(Boolean).sort((a, b) => a.x - b.x);
  const targets = decisions.flatMap((d) => branches(d.node.id).map(({ e }) => byId.get(e.to)!)).filter(Boolean);
  for (const d of decisions) {
    const [first, ...rest] = branches(d.node.id);
    if (!first) continue;
    const t = byId.get(first.e.to);
    if (!t || t.node.kind !== "action") continue;
    const cx = d.x + d.w / 2;
    const dx = Math.round(cx - (t.x + t.w / 2));
    if (dx) {
      shift(t, dx);
      // what stands right of it along the row moves right only as far as it must, ROW_GAP clear of the one before
      let edge = t.x + t.w;
      for (const u of targets.filter((u) => u !== t && saved.get(u)! > saved.get(t)!).sort((a, b) => a.x - b.x)) {
        const need = Math.round(edge + ROW_GAP - u.x);
        if (need > 0) shift(u, need);
        edge = u.x + u.w;
      }
    }
    routes.set(first.i, { ...routes.get(first.i)!, points: [{ x: cx, y: d.y + d.h }, { x: cx, y: t.y }] });
    const r0 = routes.get(first.i)!;
    if (r0.label) routes.set(first.i, { ...r0, label: { ...r0.label, x: cx + 6, y: d.y + d.h + 13 } });
    // the row's last decision: its else out of the right corner
    if (rest.length === 1 && !ir.nodes.some((m) => m.beside === d.node.id)) {
      const u = byId.get(rest[0].e.to);
      if (u) {
        const ux = u.x + u.w / 2;
        const cy = d.y + d.h / 2;
        if (ux > d.x + d.w) {
          const r = routes.get(rest[0].i)!;
          routes.set(rest[0].i, { ...r, points: [{ x: d.x + d.w, y: cy }, { x: ux, y: cy }, { x: ux, y: u.y }], label: r.label && { ...r.label, x: d.x + d.w + 4, y: cy - 4 } });
        }
      }
    }
  }
  const leaves = placed.filter((p) => p.node.kind !== "container");
  const overlap = (a: Placed, b: Placed) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const container = (p: Placed) => (p.node.parent ? byId.get(p.node.parent) : undefined);
  const bad = () =>
    leaves.some((a, k) => leaves.some((b, l) => l > k && overlap(a, b))) ||
    leaves.some((p) => {
      const c = container(p);
      return !!c && (p.x < c.x || p.x + p.w > c.x + c.w);
    }) ||
    [...routes].some(([i, r]) => {
      const e = ir.edges[i];
      const ends = [byId.get(e.from), byId.get(e.to)].filter((p): p is Placed => !!p);
      return (
        r.points.some((q, k) => k > 0 && segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, q.x, q.y, ends)) ||
        [...routes].some(([j, o]) => j > i && ir.edges[j].to !== e.to && ir.edges[j].from !== e.from && routesCross(r.points, o.points))
      );
    });
  const restore = (xs: Map<Placed, number>, rs: Map<number, Route>) => {
    for (const [p, x] of xs) p.x = x;
    routes.clear();
    for (const [i, r] of rs) routes.set(i, r);
  };
  if (bad()) return restore(saved, savedRoutes);
  // refused on its own: the row stays drawn as above
  const before = new Map(placed.map((p) => [p, p.x]));
  const beforeRoutes = new Map(routes);
  // the merge the row's branches meet at, and the straight chain after it, under the middle of the row's branches
  // (PUML-160: PlantUML's bar spans them and drops from its middle)
  const merges = [...new Set(targets.flatMap((t) => flows.filter(({ e }) => e.from === t.node.id).map(({ e }) => e.to)))];
  const merge = merges.length === 1 ? byId.get(merges[0]) : undefined;
  const into = merge ? flows.filter(({ e }) => e.to === merge.node.id) : [];
  if (merge && merge.node.classifier === "merge" && into.every(({ e }) => targets.some((t) => t.node.id === e.from))) {
    const xs = targets.map((t) => t.x + t.w / 2);
    const dx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2 - (merge.x + merge.w / 2));
    if (dx) {
      if (mergeToMiddle(ir, placed, routes, merge, dx) && bad()) restore(before, beforeRoutes);
    }
  }
}

/**
 * A merge, and the straight chain after it (one-in/one-out actions, up to the
 * first end or anything else), moved dx sideways (PUML-160, PUML-166): the
 * ways into the merge keep their level piece, now reaching it (or take a jog
 * half way), the chain's insides shift, and its way out to what stays takes
 * a jog half way. Both re-endings need a vertical end piece: when a way into
 * the chain ends level (into a side corner) or its way out starts level,
 * nothing moves and it answers false (PUML-169, w2:pC on !108). Otherwise it
 * answers true; the caller checks the result and puts it back if need be.
 */
export function mergeToMiddle(ir: RenderIr, placed: Placed[], routes: Map<number, Route>, merge: Placed, dx: number): boolean {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "flow");
  const chain = [merge];
  for (;;) {
    const outs = flows.filter(({ e }) => e.from === chain[chain.length - 1].node.id);
    if (outs.length !== 1) break;
    const n = byId.get(outs[0].e.to);
    if (!n || chain.includes(n) || n.node.kind === "container" || flows.filter(({ e }) => e.to === n.node.id).length !== 1) break;
    chain.push(n);
    if (n.node.kind !== "action" && n.node.kind !== "end") break;
  }
  const ids = new Set(chain.map((p) => p.node.id));
  const fits = flows.every(({ e, i }) => {
    const pts = routes.get(i)?.points;
    if (!pts || ids.has(e.from) === ids.has(e.to)) return true;
    const n = pts.length;
    return n >= 2 && (ids.has(e.to) ? pts[n - 2].x === pts[n - 1].x : pts[0].x === pts[1].x);
  });
  if (!fits) return false;
  for (const { e, i } of flows) {
    const r = routes.get(i);
    if (!r) continue;
    const pts = r.points.map((q) => ({ ...q }));
    const n = pts.length;
    if (ids.has(e.from) && ids.has(e.to)) routes.set(i, { ...r, points: pts.map((q) => ({ ...q, x: q.x + dx })) });
    else if (ids.has(e.to)) {
      // into the merge's top: the last level piece reaches the new place, or a jog half way
      if (n >= 3 && pts[n - 2].x === pts[n - 1].x && pts[n - 3].y === pts[n - 2].y) {
        pts[n - 2].x += dx;
        pts[n - 1].x += dx;
      } else {
        const a = pts[n - 2];
        const ym = Math.round((a.y + pts[n - 1].y) / 2);
        pts.splice(n - 1, 0, { x: a.x, y: ym }, { x: pts[n - 1].x + dx, y: ym });
        pts[pts.length - 1].x += dx;
      }
      routes.set(i, { ...r, points: pts });
    } else if (ids.has(e.from)) {
      const ym = Math.round((pts[0].y + pts[1].y) / 2);
      routes.set(i, { ...r, points: [{ x: pts[0].x + dx, y: pts[0].y }, { x: pts[0].x + dx, y: ym }, { x: pts[0].x, y: ym }, ...pts.slice(1)] });
    }
  }
  for (const p of chain) p.x += dx;
  return true;
}

/**
 * A fork's end merge, and what follows it, under the middle of the fork's
 * branches (PUML-166), as PlantUML draws it: a merge every way into which
 * comes from a node the same fork bar leads straight to moves (mergeToMiddle)
 * until it is centred between the leftmost and rightmost of them. Refused,
 * all left as it was, when a moved box would overlap a node or a moved route
 * would pass through a node or cross another route.
 */
export function forkMerge(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const flows = ir.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "flow");
  const leaves = placed.filter((p) => p.node.kind !== "container");
  for (const merge of placed) {
    if (merge.node.kind !== "decision" || merge.node.classifier !== "merge") continue;
    const into = flows.filter(({ e }) => e.to === merge.node.id);
    if (into.length < 2) continue;
    const sources = into.map(({ e }) => byId.get(e.from));
    // each from a node whose one way in comes from the same bar
    const bars = sources.map((s) => {
      const ins = s ? flows.filter(({ e }) => e.to === s.node.id) : [];
      return ins.length === 1 ? byId.get(ins[0].e.from) : undefined;
    });
    const bar = bars[0];
    if (!bar || bar.node.kind !== "bar" || bars.some((b) => b !== bar) || sources.some((s) => !s)) continue;
    const xs = sources.map((s) => s!.x + s!.w / 2);
    const dx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2 - (merge.x + merge.w / 2));
    if (!dx) continue;
    const xs0 = new Map(placed.map((p) => [p, p.x]));
    const before = new Map(routes);
    if (!mergeToMiddle(ir, placed, routes, merge, dx)) continue;
    const moved = placed.filter((p) => p.x !== xs0.get(p));
    const changed = [...routes].filter(([i, r]) => before.get(i) !== r);
    const overlap = (a: Placed, b: Placed) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const bad =
      moved.some((m) => leaves.some((o) => o !== m && !moved.includes(o) && overlap(m, o))) ||
      changed.some(([i, r]) => {
        const e = ir.edges[i];
        const ends = [byId.get(e.from), byId.get(e.to)].filter((p): p is Placed => !!p);
        return (
          r.points.some((q, k) => k > 0 && segmentCrosses(leaves, r.points[k - 1].x, r.points[k - 1].y, q.x, q.y, ends)) ||
          [...routes].some(([j, o]) => j !== i && ir.edges[j].to !== e.to && ir.edges[j].from !== e.from && routesCross(r.points, o.points))
        );
      });
    if (!bad) continue;
    for (const [p, x] of xs0) p.x = x;
    routes.clear();
    for (const [i, r] of before) routes.set(i, r);
  }
}

/** How far above a merge diamond the branches that rejoin there meet on a bar: room for one arrowhead (PUML-140). */
export const JOIN_GAP = 18;
/** The least a branch drops from its node before it meets the bar. */
const JOIN_DROP = 8;
/** How far off the diamond's middle the carrier may run and still go straight in. */
const JOIN_SNAP = 4;

/**
 * Branches that rejoin at a merge diamond meet on a bar first (PUML-140).
 *
 * Every flow the layout routed into a merge's top corner would put its own
 * arrowhead on that one point. PlantUML drops each branch straight onto one
 * horizontal bar above the diamond and draws a single arrow from the bar into
 * it, so here each such route becomes its node's exit, straight down to the
 * bar, and along it to the diamond's centre, without an arrowhead; the one
 * nearest the centre carries on into the diamond with the arrow. A branch
 * whose way down or along the bar would cross another node keeps its route,
 * and a merge with no room above it, or fewer than two branches that fit,
 * is left as it was.
 */
export function joinAtMerges(ir: RenderIr, placed: Placed[], routes: Map<number, Route>): void {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const leaves = placed.filter((p) => p.node.kind !== "container");
  for (const merge of placed) {
    if (merge.node.kind !== "decision" || classifierOf(merge.node) !== "merge") continue;
    const cx = Math.round(merge.x + merge.w / 2);
    const top = merge.y;
    type In = { index: number; route: Route; source: Placed; start: { x: number; y: number } };
    const into: In[] = [];
    ir.edges.forEach((edge, index) => {
      if (edge.kind !== "flow" || edge.to !== merge.node.id) return;
      const route = routes.get(index);
      const source = byId.get(edge.from);
      if (!route || !source || route.points.length < 2) return;
      const end = route.points[route.points.length - 1];
      if (Math.abs(end.y - top) > 2 || end.x < merge.x || end.x > merge.x + merge.w) return; // not on its top corner
      into.push({ index, route, source, start: route.points[0] });
    });
    const others = [...routes].filter(([i]) => !into.some((j) => j.index === i)).map(([, r]) => r.points);
    const fits = (points: { x: number; y: number }[], source: Placed) =>
      points.every((p, i) => i === 0 || !segmentCrosses(leaves, points[i - 1].x, points[i - 1].y, p.x, p.y, [source, merge])) &&
      !others.some((r) => routesCross(points, r));
    /** The branch's straight drop from its node's exit to a bar at y, or nothing when it does not fit. */
    const straight = (j: In, y: number) =>
      Math.abs(j.start.y - (j.source.y + j.source.h)) <= 2 && j.start.y + JOIN_DROP <= y && fits([j.start, { x: j.start.x, y }, { x: cx, y }], j.source)
        ? [j.start, { x: j.start.x, y }]
        : undefined;
    /** The branch's own route up to its last level piece, when it ends level and then down into the corner (PUML-143). */
    const level = (j: In) => {
      const pts = j.route.points;
      const n = pts.length;
      if (n < 3 || pts[n - 2].x !== pts[n - 1].x || pts[n - 3].y !== pts[n - 2].y) return undefined;
      return { y: pts[n - 2].y, points: pts.slice(0, n - 1) };
    };
    // the bar 18 px above the diamond, every branch dropping straight onto it (PUML-140)
    let bar = top - JOIN_GAP;
    // near: how close the branch comes to the diamond's middle, which picks the one that carries the arrow
    type Joined = { j: In; points: { x: number; y: number }[]; near: number; own?: boolean };
    const drop = (j: In, y: number): Joined[] => {
      const points = straight(j, y);
      return points ? [{ j, points, near: j.start.x }] : [];
    };
    let joined: Joined[] = into.flatMap((j) => drop(j, bar));
    // a branch refused its straight drop joins on its own route's last level piece, and the bar moves to that level
    const refused = into.filter((j) => !joined.some((k) => k.j === j));
    const levels = refused.map(level);
    const at = levels[0]?.y;
    if (refused.length && at !== undefined && top - at >= 12 && levels.every((l) => l?.y === at)) {
      const onLevel = refused.flatMap((j, i) => {
        const pts = levels[i]!.points;
        const end = pts[pts.length - 1].x;
        return fits([pts[pts.length - 2], { x: cx, y: at }], j.source) ? [{ j, points: pts.slice(0, -1), near: end, own: true }] : [];
      });
      const dropped = into.filter((j) => !refused.includes(j)).flatMap((j) => drop(j, at));
      if (onLevel.length + dropped.length > joined.length && onLevel.length + dropped.length >= 2) {
        bar = at;
        joined = [...dropped, ...onLevel];
      }
    }
    // else a refused branch whose own route comes down into the corner past the bar's height is cut there and runs
    // along the bar, the bar staying 18 px above the diamond
    if (refused.length && bar === top - JOIN_GAP) {
      const cut = refused.flatMap((j): Joined[] => {
        const pts = j.route.points;
        const n = pts.length;
        if (n < 3 || pts[n - 2].x !== pts[n - 1].x || pts[n - 2].y + JOIN_DROP > bar) return [];
        const points = [...pts.slice(0, n - 1), { x: pts[n - 1].x, y: bar }];
        return fits([points[points.length - 1], { x: cx, y: bar }], j.source) ? [{ j, points, near: pts[n - 1].x, own: true }] : [];
      });
      if (joined.length + cut.length >= 2 && cut.length) joined = [...joined, ...cut];
    }
    if (joined.length < 2) continue;
    const carrier = joined.reduce((a, b) => (Math.abs(b.near - cx) < Math.abs(a.near - cx) ? b : a));
    // a carrier a few pixels off the diamond's middle leaves its node that much aside, under the corner, and goes
    // straight in: no jog on the bar, the arrow on the corner (w2:pC on !77)
    if (carrier.points.length === 2 && Math.abs(carrier.points[0].x - cx) <= JOIN_SNAP)
      carrier.points = [{ x: cx, y: carrier.points[0].y }, { x: cx, y: bar }];
    // a carrier on its own route cut at the bar, that far off the middle, moves its last way down under the corner
    else if (carrier.own && Math.abs(carrier.near - cx) <= JOIN_SNAP) {
      const n = carrier.points.length;
      if (n >= 3 && carrier.points[n - 1].x === carrier.near && carrier.points[n - 2].x === carrier.points[n - 1].x)
        carrier.points = [...carrier.points.slice(0, n - 2), { x: cx, y: carrier.points[n - 2].y }, { x: cx, y: bar }];
    }
    for (const k of joined) {
      const last = k.points[k.points.length - 1];
      const points = last.x === cx ? [...k.points] : [...k.points, { x: cx, y: bar }];
      if (k === carrier) points.push({ x: cx, y: top });
      // a label goes with the new way down, beside its start, as a straight flow's is (w2:p23 on !77); a branch on its
      // own route keeps the label the layout gave it
      const old = k.j.route.label;
      const label = old && !k.own ? { x: k.points[0].x + 6, y: k.points[0].y + 13, w: old.w, h: old.h } : old;
      routes.set(k.j.index, { ...k.j.route, points, label, head: k === carrier });
    }
  }
}

/** The straight route of an edge between two nodes of one row (PUML-131):
 * from the right corner of the first to the left corner of the second,
 * with one step at half way when their middles are not level. */
export function acrossRoute(placed: Placed[], edge: IrEdge): Route | undefined {
  const s = placed.find((p) => p.node.id === edge.from);
  const t = placed.find((p) => p.node.id === edge.to);
  if (!s || !t) return undefined;
  const ty = Math.round(t.y + t.h / 2);
  // middles that differ only by rounding are one row: a straight line at the
  // target's, not a one-pixel jog (PUML-142)
  const sy = Math.abs(Math.round(s.y + s.h / 2) - ty) <= 1 ? ty : Math.round(s.y + s.h / 2);
  const sx = Math.round(t.x >= s.x ? s.x + s.w : s.x);
  const tx = Math.round(t.x >= s.x ? t.x : t.x + t.w);
  const mid = Math.round((sx + tx) / 2);
  const points = sy === ty ? [{ x: sx, y: sy }, { x: tx, y: ty }] : [{ x: sx, y: sy }, { x: mid, y: sy }, { x: mid, y: ty }, { x: tx, y: ty }];
  const w = (edge.label?.length ?? 0) * LABEL_CHAR_W;
  return { points, label: edge.label ? { x: Math.round(mid - w / 2), y: Math.min(sy, ty) - 4, w, h: LABEL_H } : undefined };
}

const LANE_PAD = 28;
const LANE_HEAD = 28;

/** Swimlane layout (spike PUML-53): one ELK pass over the flow alone gives
 * the layers (y) and the order inside each lane; every lane becomes a
 * column whose bands of vertically overlapping nodes are packed and
 * centred, so a linear chain runs straight down its lane. Edges are routed
 * orthogonally by hand: down through the gap between layers, back edges
 * through a channel on the right. */
export async function layoutLanes(ir: RenderIr): Promise<{ placed: Placed[]; routes: Map<number, Route> }> {
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  const lanes = ir.nodes.filter((n) => n.kind === "container" && n.classifier === "swimlane");
  const laneIndex = new Map(lanes.map((l, i) => [l.id, i]));
  const laneOf = (n: IrNode): number => {
    for (let cur: IrNode | undefined = n; cur; cur = cur.parent ? byId.get(cur.parent) : undefined) {
      const i = laneIndex.get(cur.id);
      if (i !== undefined) return i;
    }
    return 0;
  };
  const leaves = ir.nodes.filter((n) => n.kind !== "container");
  const leafIds = new Set(leaves.map((n) => n.id));
  const root: ElkNode = {
    id: "root",
    layoutOptions: { ...LAYOUT_OPTIONS, ...FLOW_OPTIONS },
    children: leaves.map((n) => ({ id: n.id, ...nodeSize(n) })).map((c) => ({ id: c.id, width: c.w, height: c.h })),
    edges: ir.edges
      .map((e, i) => ({ id: `e${i}`, sources: [e.from], targets: [e.to] }))
      .filter((e) => leafIds.has(e.sources[0]) && leafIds.has(e.targets[0])),
  };
  const laid = await elk.layout(root);
  type Pos = { node: IrNode; x: number; y: number; w: number; h: number; lx: number };
  const pos = new Map<string, Pos>();
  for (const c of laid.children ?? []) {
    const node = byId.get(c.id)!;
    pos.set(c.id, { node, x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0, lx: 0 });
  }
  const laneW = lanes.map(() => 0);
  for (let i = 0; i < lanes.length; i++) {
    const mine = [...pos.values()].filter((p) => laneOf(p.node) === i).sort((a, b) => a.y - b.y || a.x - b.x);
    const bands: Pos[][] = [];
    let bottom = -Infinity;
    for (const p of mine) {
      if (p.y < bottom && bands.length) bands[bands.length - 1].push(p);
      else bands.push([p]);
      bottom = Math.max(bottom, p.y + p.h);
    }
    const widths = bands.map((band) => {
      band.sort((a, b) => a.x - b.x);
      let x = 0;
      for (const p of band) {
        p.lx = x;
        x += p.w + GAP_X;
      }
      return x - GAP_X;
    });
    laneW[i] = Math.max(0, ...widths);
    bands.forEach((band, b) => band.forEach((p) => (p.lx += (laneW[i] - widths[b]) / 2)));
  }
  const laneX: number[] = [];
  let x = PAD;
  for (let i = 0; i < lanes.length; i++) {
    laneX.push(x);
    x += 2 * LANE_PAD + laneW[i];
  }
  const top = PAD + LANE_HEAD + PAD;
  let bottom = top;
  const placed: Placed[] = [];
  const byLeaf = new Map<string, Placed>();
  for (const p of pos.values()) {
    const lane = laneOf(p.node);
    const q: Placed = { node: p.node, x: Math.round(laneX[lane] + LANE_PAD + p.lx), y: Math.round(top + p.y), w: p.w, h: p.h };
    placed.push(q);
    byLeaf.set(p.node.id, q);
    bottom = Math.max(bottom, q.y + q.h);
  }
  const height = bottom + PAD;
  // partitions: the bounding box of their descendants
  for (const c of ir.nodes.filter((n) => n.kind === "container" && n.classifier !== "swimlane")) {
    const inside = placed.filter((p) => {
      for (let cur: IrNode | undefined = p.node; cur; cur = cur.parent ? byId.get(cur.parent) : undefined) if (cur.parent === c.id) return true;
      return false;
    });
    if (!inside.length) continue;
    const x0 = Math.min(...inside.map((p) => p.x)) - CONTAINER_PAD;
    const y0 = Math.min(...inside.map((p) => p.y)) - CONTAINER_LABEL_H - 6;
    const x1 = Math.max(...inside.map((p) => p.x + p.w)) + CONTAINER_PAD;
    const y1 = Math.max(...inside.map((p) => p.y + p.h)) + CONTAINER_PAD / 2;
    placed.push({ node: c, x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
  lanes.forEach((lane, i) => placed.push({ node: lane, x: laneX[i], y: PAD, w: 2 * LANE_PAD + laneW[i], h: height - PAD }));
  // routes
  const routes = new Map<number, Route>();
  let channels = 0;
  ir.edges.forEach((edge, index) => {
    if (edge.kind !== "flow") return;
    const s = byLeaf.get(edge.from);
    const t = byLeaf.get(edge.to);
    if (!s || !t) return;
    const sx = Math.round(s.x + s.w / 2);
    const tx = Math.round(t.x + t.w / 2);
    if (t.y >= s.y + s.h) {
      const y0 = s.y + s.h;
      const y1 = t.y;
      const mid = Math.round((y0 + y1) / 2);
      const points = sx === tx ? [{ x: sx, y: y0 }, { x: tx, y: y1 }] : [{ x: sx, y: y0 }, { x: sx, y: mid }, { x: tx, y: mid }, { x: tx, y: y1 }];
      const left = tx < sx;
      const label = edge.label
        ? { x: left ? sx - 6 - edge.label.length * LABEL_CHAR_W : sx + 6, y: y0 + 13, w: edge.label.length * LABEL_CHAR_W, h: LABEL_H }
        : undefined;
      routes.set(index, { points, label });
    } else {
      const channel = Math.max(s.x + s.w, t.x + t.w) + 18 + 10 * (channels++ % 4);
      const sy = Math.round(s.y + s.h / 2);
      const ty = Math.round(t.y + t.h / 2);
      const points = [{ x: s.x + s.w, y: sy }, { x: channel, y: sy }, { x: channel, y: ty }, { x: t.x + t.w, y: ty }];
      routes.set(index, {
        points,
        label: edge.label ? { x: channel + 4, y: Math.round((sy + ty) / 2), w: edge.label.length * LABEL_CHAR_W, h: LABEL_H } : undefined,
      });
    }
  });
  return { placed, routes };
}

// ── SVG emission ─────────────────────────────────────────────────────────────

/**
 * How big an arrowhead is drawn, as a multiple of its natural size.
 *
 * This is geometry, not paint: a marker's size lives in attributes that CSS
 * cannot reach, so the one token that controls it is read here instead of by
 * the browser. A diagram of many short wires reads as mostly arrowhead at the
 * natural size; `--pr-arrow-size: 0.7` gives it back its lines.
 */
export function arrowScale(tokens: Record<string, string> | undefined): number {
  const raw = Number(tokens?.["--pr-arrow-size"]);
  return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 4) : 1;
}

/** The id suffix of the arrowheads drawn in one colour (PUML-133). */
export function colorKey(color: string): string {
  return `-c-${color.replace(/[^0-9A-Za-z]/g, "")}`;
}

/** The arrowheads again, in each colour an edge asks for: a marker is
 * painted where it is defined, so a coloured line needs its own. */
export function colouredMarkers(base: string, colors: string[]): string {
  return [...new Set(colors)]
    .map((color) =>
      base
        .replace(/<marker id="([^"]*)"/g, (_m, id: string) => `<marker id="${id}${colorKey(color)}"`)
        .replace(/<path( class="([^"]*)")?/g, (_m, cls: string | undefined, name: string | undefined) =>
          `<path${cls ?? ""} style="stroke:${esc(color)};${name === "pr-solid" || name === "pr-filled" ? `fill:${esc(color)}` : ""}"`,
        ),
    )
    .join("");
}

export const markers = (px: string, scale = 1) => {
  const at = (n: number) => Math.round(n * scale * 100) / 100;
  return `
  <marker id="${px}tri" viewBox="0 0 14 12" refX="13" refY="6" markerWidth="${at(14)}" markerHeight="${at(12)}" orient="auto"><path d="M1,1 L13,6 L1,11 Z"/></marker>
  <marker id="${px}diamond-filled" viewBox="0 0 16 10" refX="15" refY="5" markerWidth="${at(16)}" markerHeight="${at(10)}" orient="auto"><path class="pr-filled" d="M1,5 L8,1 L15,5 L8,9 Z"/></marker>
  <marker id="${px}diamond" viewBox="0 0 16 10" refX="15" refY="5" markerWidth="${at(16)}" markerHeight="${at(10)}" orient="auto"><path d="M1,5 L8,1 L15,5 L8,9 Z"/></marker>
  <marker id="${px}arrow" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="${at(12)}" markerHeight="${at(12)}" orient="auto"><path class="pr-open" d="M1,1 L11,6 L1,11"/></marker>
  <marker id="${px}tri-solid" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="${at(11)}" markerHeight="${at(11)}" orient="auto"><path class="pr-solid" d="M1,1 L11,6 L1,11 Z"/></marker>
`;
};

const MARKER_BY_KIND: Record<string, string> = {
  inheritance: "tri",
  realization: "tri",
  composition: "diamond-filled",
  aggregation: "diamond",
  dependency: "arrow",
  association: "arrow",
  flow: "tri-solid",
};

export function anchor(p: Placed, other: Placed): { x: number; y: number } {
  const cx = p.x + p.w / 2;
  if (other.y + other.h <= p.y) return { x: cx, y: p.y };
  if (other.y >= p.y + p.h) return { x: cx, y: p.y + p.h };
  const cy = p.y + p.h / 2;
  return other.x >= cx ? { x: p.x + p.w, y: cy } : { x: p.x, y: cy };
}

export function classifierOf(node: IrNode): string | undefined {
  return node.classifier ?? (node.stereotype === "function" ? "function" : undefined);
}

/** Where a port sits on its owner's border: as declared, else by direction. */
export function sideOf(node: IrNode): string {
  return node.side ?? (node.direction === "out" ? "east" : "west");
}

export function emitNode(p: Placed, px: string): string {
  const node = p.node;
  const classifier = classifierOf(node);
  const classes = [
    `pr-${node.kind}`,
    node.kind === "port" && sideOf(node) === "east" ? "pr-port-out" : "",
    classifier ? `pr-classifier-${classifier}` : "",
    node.stereotype ? `pr-stereotype-${node.stereotype.replace(/\W+/g, "-")}` : "",
    node.abstract ? "pr-abstract" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const parts: string[] = [
    `<g id="${px}${esc(node.id)}" data-id="${esc(node.id)}" class="${classes}"${refAttrs(node.refs)}>`,
    tooltip(node.title),
  ];
  if (node.kind === "port") {
    // A square on its block's border, with the name outside it and raised:
    // beside the square is where the wire arrives, and over the square is
    // the block's own content. The corner between them is free.
    const east = sideOf(node) === "east";
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}"/>`);
    parts.push(
      p.label
        // Inside the block, in the room the layout reserved for it.
        ? `<text class="pr-port-label" x="${east ? p.label.x + p.label.w : p.label.x}" y="${p.label.y + p.label.h - 1}"${east ? ' text-anchor="end"' : ""}>${esc(node.label)}</text>`
        : `<text class="pr-port-label" x="${east ? p.x + p.w + 2 : p.x - 2}" y="${p.y - 3}"${east ? "" : ' text-anchor="end"'}>${esc(node.label)}</text>`,
    );
  } else if (node.kind === "container" && classifier === "swimlane") {
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}"/>`);
    parts.push(`<line class="pr-sep" x1="${p.x}" y1="${p.y + LANE_HEAD}" x2="${p.x + p.w}" y2="${p.y + LANE_HEAD}"/>`);
    parts.push(`<text class="pr-header" x="${p.x + p.w / 2}" y="${p.y + 18}" text-anchor="middle">${esc(node.label)}</text>`);
  } else if (node.kind === "container") {
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="6"/>`);
    parts.push(`<text class="pr-header" x="${p.x + 10}" y="${p.y + 15}">${esc(node.label)}</text>`);
  } else if (node.kind === "action") {
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="10"/>`);
    noteLines(node).forEach((line, i) =>
      parts.push(`<text x="${p.x + p.w / 2}" y="${p.y + PAD + 8 + i * LINE_H}">${esc(line)}</text>`),
    );
  } else if (node.kind === "decision") {
    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;
    parts.push(`<path d="M${cx},${p.y} L${p.x + p.w},${cy} L${cx},${p.y + p.h} L${p.x},${cy} Z"/>`);
    if (node.label) parts.push(`<text x="${cx}" y="${cy + 4}">${esc(node.label)}</text>`);
  } else if (node.kind === "start") {
    parts.push(`<circle cx="${p.x + p.w / 2}" cy="${p.y + p.h / 2}" r="${p.w / 2 - 1}"/>`);
  } else if (node.kind === "end") {
    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;
    const r = p.w / 2 - 1;
    parts.push(`<circle class="pr-ring" cx="${cx}" cy="${cy}" r="${r}"/>`);
    if (node.classifier === "end") {
      const k = r * 0.55;
      parts.push(`<path class="pr-cross" d="M${cx - k},${cy - k} L${cx + k},${cy + k} M${cx - k},${cy + k} L${cx + k},${cy - k}"/>`);
    } else {
      parts.push(`<circle class="pr-core" cx="${cx}" cy="${cy}" r="${r - 4}"/>`);
    }
  } else if (node.kind === "bar") {
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="2"/>`);
  } else if (node.kind === "note") {
    const f = NOTE_FOLD;
    parts.push(`<path d="M${p.x},${p.y} H${p.x + p.w - f} L${p.x + p.w},${p.y + f} V${p.y + p.h} H${p.x} Z"/>`);
    parts.push(`<path d="M${p.x + p.w - f},${p.y} V${p.y + f} H${p.x + p.w}"/>`);
    noteLines(node).forEach((line, i) =>
      parts.push(`<text x="${p.x + PAD}" y="${p.y + PAD + 12 + i * LINE_H}">${esc(line)}</text>`),
    );
  } else {
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="4"/>`);
    let ty = p.y + PAD + 12;
    const sections = node.sections ?? [];
    // header band with rounded top corners, painted under the header text
    const r = 4;
    const bandH = sections.length ? PAD + 12 + (node.stereotype ? LINE_H : 0) + SECTION_GAP + 6 : p.h;
    parts.push(
      `<path class="pr-head" d="M${p.x + r},${p.y} H${p.x + p.w - r} A${r},${r} 0 0 1 ${p.x + p.w},${p.y + r} V${p.y + bandH} H${p.x} V${p.y + r} A${r},${r} 0 0 1 ${p.x + r},${p.y} Z"/>`,
    );
    if (node.stereotype) {
      parts.push(`<text class="pr-stereo" x="${p.x + PAD}" y="${ty - 2}">${esc(`«${node.stereotype}»`)}</text>`);
      ty += LINE_H;
    }
    const letter =
      node.abstract && !classifier ? "A" : (BADGE[classifier ?? "class"] ?? (classifier ?? "C")[0].toUpperCase());
    parts.push(`<circle class="pr-badge" cx="${p.x + PAD + 7}" cy="${ty - 4}" r="7"/>`);
    parts.push(`<text class="pr-badge-text" x="${p.x + PAD + 7}" y="${ty - 0.5}" text-anchor="middle">${esc(letter)}</text>`);
    parts.push(`<text class="pr-header" x="${p.x + PAD + BADGE_W}" y="${ty}">${esc(node.label)}</text>`);
    ty += LINE_H;
    for (const section of sections) {
      const sepY = ty - LINE_H + SECTION_GAP + 6;
      parts.push(`<line class="pr-sep" x1="${p.x}" y1="${sepY}" x2="${p.x + p.w}" y2="${sepY}"/>`);
      ty += SECTION_GAP;
      for (const line of section) {
        const { visibility, inner } = memberMarkup(line);
        if (visibility) {
          parts.push(`<circle class="pr-vis pr-vis-${visibility}" cx="${p.x + PAD + 4}" cy="${ty - 4}" r="3.5"/>`);
        }
        parts.push(`<text x="${p.x + PAD + (visibility ? DOT_W : 0)}" y="${ty}">${inner}</text>`);
        ty += LINE_H;
      }
    }
  }
  parts.push("</g>");
  return linked(node.href, parts.join(""));
}

export function emitEdge(edge: IrEdge, byId: Map<string, Placed>, px: string, route?: Route): { path: string; label: string } {
  const from = byId.get(edge.from);
  const to = byId.get(edge.to);
  if (!from || !to) return { path: "", label: "" };
  const routed = route && route.points.length >= 2 ? route.points : [anchor(from, to), anchor(to, from)];
  // The diamond of a composition or an aggregation sits on the whole — the
  // edge's source in PlantUML (`A *-- B`) — so those paths are drawn from
  // the part to the whole and the end marker lands on the right box.
  const points = DIAMOND.has(edge.kind) ? [...routed].reverse() : routed;
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  const marker = route?.head === false ? undefined : MARKER_BY_KIND[edge.kind];
  const tint = edge.color ? colorKey(edge.color) : "";
  const markerAttr = marker ? ` marker-end="url(#${px}${marker}${tint})"` : "";
  const ink = edge.color ? ` style="stroke:${esc(edge.color)}"` : "";
  let label = "";
  if (edge.label) {
    let at: { x: number; y: number } | undefined = route?.label;
    if (!at) {
      // no routed label: beside the midpoint of the longest segment
      let best = 0;
      for (let i = 1; i < points.length; i++) {
        const len = Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
        if (len > Math.abs(points[best + 1]?.x - points[best].x) + Math.abs(points[best + 1]?.y - points[best].y)) best = i - 1;
      }
      const a = points[best];
      const b = points[best + 1] ?? a;
      at = { x: Math.round((a.x + b.x) / 2) + 6, y: Math.round((a.y + b.y) / 2) - 4 };
    }
    const lines = edge.label.split("\n");
    const rows = lines
      .map((line, i) => `<tspan x="${at.x}" dy="${i === 0 ? 0 : LABEL_H}">${esc(line)}</tspan>`)
      .join("");
    label = `<text class="pr-edge-label" x="${at.x}" y="${at.y}">${lines.length === 1 ? esc(edge.label) : rows}</text>`;
  }
  // A relation is a hair-thin line and a hair-thin line is a hair-thin
  // target: pointing at one with a mouse is luck. An invisible companion
  // along the same path takes the pointer, so the line is as easy to hit as
  // a box. It carries the identity and the tooltip; the drawn line carries
  // the ink and keeps out of the way.
  const path =
    `<g class="pr-edge-group" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}"${refAttrs(edge.refs)}>` +
    tooltip(edge.title) +
    `<path class="pr-edge-hit" d="${d}"/>` +
    `<path class="pr-edge pr-edge-${edge.kind}" d="${d}"${markerAttr}${ink}/>` +
    `</g>`;
  return { path: linked(edge.href, path), label };
}

/** How many names a notice lists before it starts counting instead. */
const NAMED = 4;

/**
 * The endpoints that name nothing this document declares, as one line.
 *
 * The engine draws an edge only when both of its ends were placed, so this
 * is the difference between what the producer asked for and what the
 * drawing can show.
 */
export function danglingNotice(ir: RenderIr, placed: Placed[]): string | undefined {
  const drawn = new Set(placed.map((p) => p.node.id));
  const missing: string[] = [];
  let lost = 0;
  for (const edge of ir.edges) {
    const ends = [edge.from, edge.to].filter((end) => !drawn.has(end));
    if (ends.length === 0) continue;
    lost += 1;
    for (const end of ends) if (!missing.includes(end)) missing.push(end);
  }
  if (lost === 0) return undefined;
  const shown = missing.slice(0, NAMED).join(", ");
  const rest = missing.length - NAMED;
  return (
    `${lost} relation${lost === 1 ? "" : "s"} not drawn: ` +
    `${shown}${rest > 0 ? ` and ${rest} more` : ""} ` +
    `${missing.length === 1 ? "is" : "are"} not declared in this diagram.`
  );
}

/**
 * The relations that stop at a block instead of at one of its ports.
 *
 * A block that declares a boundary says signals cross it there. A wire drawn
 * to the block itself lands wherever the router has room, beside ports that
 * are left looking unconnected — the drawing then says something the model
 * does not. Which port is meant is not for the engine to guess, so it says
 * which blocks are involved and what they offer.
 */
export function unportedNotice(ir: RenderIr, placed: Placed[]): string | undefined {
  const drawn = new Set(placed.map((p) => p.node.id));
  const portsOf = new Map<string, { in: string[]; out: string[] }>();
  for (const node of ir.nodes) {
    if (node.kind !== "port" || !node.parent) continue;
    const sides = portsOf.get(node.parent) ?? { in: [], out: [] };
    sides[node.direction === "out" ? "out" : "in"].push(node.label);
    portsOf.set(node.parent, sides);
  }
  const named = new Map<string, string[]>();
  let count = 0;
  for (const edge of ir.edges) {
    let counted = false;
    for (const [end, want] of [[edge.to, "in"], [edge.from, "out"]] as const) {
      const sides = portsOf.get(end);
      if (!sides || !drawn.has(end) || sides[want].length === 0) continue;
      if (!counted) {
        count += 1;
        counted = true;
      }
      // A block can be reached from both sides; name every port that was
      // available, not only the last one looked at.
      const seen = named.get(end) ?? [];
      named.set(end, [...seen, ...sides[want].filter((p) => !seen.includes(p))]);
    }
  }
  if (count === 0) return undefined;
  const blocks = [...named].map(([id, ports]) => `${id.split(".").pop()} (${ports.join(", ")})`);
  const shown = blocks.slice(0, NAMED).join("; ");
  const rest = blocks.length - NAMED;
  return (
    `${count} relation${count === 1 ? "" : "s"} reach a block instead of one of its ports: ` +
    `${shown}${rest > 0 ? ` and ${rest} more` : ""}. Name the port, as in Block::port.`
  );
}

export function emit(ir: RenderIr, placed: Placed[], routes: Map<number, Route>, tokens?: Record<string, string>): string {
  // The frame is the content's bounding box plus PAD on every side.
  // The frame is the bounding box of the nodes and of the routed edges,
  // with the same pad on every side.
  const xs = [...placed.map((p) => p.x), ...placed.map((p) => p.x + p.w)];
  const ys = [...placed.map((p) => p.y), ...placed.map((p) => p.y + p.h)];
  // A port's name is drawn outside its block, so the frame has to know
  // about it or the first letter falls off the canvas.
  for (const p of placed) {
    if (p.node.kind !== "port") continue;
    // Only a name drawn outside needs room outside; one the layout placed
    // inside the block is already inside the frame.
    if (p.label) continue;
    const reach = p.node.label.length * 6 + 4;
    xs.push(sideOf(p.node) === "east" ? p.x + p.w + reach : p.x - reach);
    ys.push(p.y - 14);
  }
  for (const route of routes.values()) {
    for (const p of route.points) { xs.push(p.x); ys.push(p.y); }
    // A relation's label is placed beside its route and can sit outside the
    // span of the route itself, so the frame counts it too — a label the
    // canvas does not reach is drawn and then clipped away.
    if (route.label) {
      xs.push(route.label.x, route.label.x + route.label.w);
      ys.push(route.label.y - LABEL_H, route.label.y + route.label.h - LABEL_H);
    }
  }
  // A producer's notice sits below the content, or alone when there is
  // nothing else; an IR with nothing to draw says so (REQ-00021-1). An edge
  // whose end names nothing cannot be drawn either, and dropping it in
  // silence is how a diagram ends up quietly missing a wire: the names that
  // resolved to nothing are reported the same way. When the document drew
  // nothing at all its producer has already said so, so this stays quiet.
  const notice = [
    ir.notice,
    placed.length === 0 ? undefined : danglingNotice(ir, placed),
    placed.length === 0 ? undefined : unportedNotice(ir, placed),
  ]
    .filter(Boolean)
    .join("\n") || (placed.length === 0 ? "Nothing to draw." : undefined);
  let noticeBlock = "";
  if (notice) {
    const x = xs.length ? Math.min(...xs) : 0;
    const y = ys.length ? Math.max(...ys) + 2 * PAD : 0;
    const block = noticeMarkup(notice, x, y);
    noticeBlock = block.markup;
    xs.push(x, x + block.w);
    ys.push(y, y + block.h);
  }
  const minX = (xs.length ? Math.min(...xs) : 0) - PAD;
  const minY = (ys.length ? Math.min(...ys) : 0) - PAD;
  const width = (xs.length ? Math.max(...xs) : 10) + PAD - minX;
  const height = (ys.length ? Math.max(...ys) : 10) + PAD - minY;
  const page = pageMarkup(ir.page, { minX, minY, width, height });
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const containers = placed.filter((p) => p.node.kind === "container");
  const leaves = placed.filter((p) => p.node.kind !== "container");
  const px = idPrefix(ir.title);
  // Paint order (REQ-00016-1): containers parent-first (placed lists a
  // subtree before its frame, so reversing paints the outer frame under
  // the inner ones), then edges, then leaves, then edge labels so no box
  // covers a label.
  const edges = ir.edges.map((e, i) => emitEdge(e, byId, px, routes.get(i)));
  const body = [
    ...[...containers].reverse().map((p) => emitNode(p, px)),
    ...edges.map((e) => e.path),
    ...leaves.map((p) => emitNode(p, px)),
    ...edges.map((e) => e.label),
  ]
    .filter(Boolean)
    .join("\n");
  return [
    svgRoot(page.box.minX, page.box.minY, page.box.width, page.box.height),
    ir.title ? `<title>${esc(ir.title)}</title>` : "",
    `<style>${STYLE}${tokenStyle(tokens)}</style>`,
    `<defs>${markers(px, arrowScale(tokens))}${colouredMarkers(markers(px, arrowScale(tokens)), ir.edges.flatMap((e) => (e.color ? [e.color] : [])))}</defs>`,
    body,
    noticeBlock,
    page.markup,
    "</svg>",
  ]
    .filter(Boolean)
    .join("\n");
}
