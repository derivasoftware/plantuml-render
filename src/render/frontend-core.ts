/**
 * PlantUML frontend core: tree-sitter CST → render-IR (class subset).
 *
 * Environment-neutral: works over any structurally tree-sitter-shaped
 * node (node binding or web-tree-sitter). Anything outside the class
 * subset (raw frontier, display directives, sequence constructs) is
 * simply not drawn — the IR carries what the subset expresses.
 */

import { activityToIr, isActivity } from "./activity.js";
import { isState, stateToIr } from "./state.js";
import { type IrEdge, type IrNode, type IrPage, type IrPageLine, type RenderIr, type SectionKind } from "./ir.js";

/** Structural view of a tree-sitter node — satisfied by both the node
 * binding and web-tree-sitter, so one mapping serves CLI and webview. */
export interface CstNode {
  type: string;
  text: string;
  children: CstNode[];
  namedChildren: CstNode[];
  childForFieldName(name: string): CstNode | null;
  /** Offset of the node in the source; tree-sitter sets it, a hand-built
   * node may leave it out. */
  startIndex?: number;
}

type Node = CstNode;

/** Structural decode of a relation operator: head/tail decorations on a
 * dashed or dotted core, direction hints stripped. Reversed forms
 * (`B <|-- A` ≡ `A --|> B`) swap the endpoints so the stored edge is
 * canonical. Plain links (`--`, `..`) draw as associations. */
export function decodeOperator(
  op: string,
): { kind: IrEdge["kind"]; swapped: boolean } | null {
  const m = /^(<\||<|\*|o)?([-.]+(?:(?:left|right|up|down)[-.]+)?)(\|>|>|\*|o)?$/.exec(
    op,
  );
  if (!m) return null;
  const [, head, core, tail] = m;
  const dotted = core.includes(".");
  if (tail === "|>") return { kind: dotted ? "realization" : "inheritance", swapped: false };
  if (head === "<|") return { kind: dotted ? "realization" : "inheritance", swapped: true };
  if (head === "*") return { kind: "composition", swapped: false };
  if (tail === "*") return { kind: "composition", swapped: true };
  if (head === "o") return { kind: "aggregation", swapped: false };
  if (tail === "o") return { kind: "aggregation", swapped: true };
  if (tail === ">") return { kind: dotted ? "dependency" : "association", swapped: false };
  if (head === "<") return { kind: dotted ? "dependency" : "association", swapped: true };
  return { kind: "association", swapped: false };
}

/** A message arrow of a sequence diagram: a dashed core, maybe coloured
 * (`-[#red]>`), with one arrowhead (`>`, `>>`, `\`, `/`, or reversed `<`),
 * and none of a class diagram's ends (`.`, `|>`, `*`, `o`). */
const MESSAGE_ARROW = /^(?:<<?|[\\/])?-+(?:\[[^\]]*\]-*)?(?:>>?|[\\/])?$/;

/** Nodes only a class diagram declares. */
const CLASS_ONLY = new Set(["class_declaration", "interface_declaration", "enum_declaration", "entity_body", "package_block", "namespace_block"]);

/** A diagram is a sequence diagram when it declares participants or
 * frames, or when it is made of messages alone: relations whose every arrow
 * is a message arrow between names the grammar reads whole, with nothing a
 * class diagram declares. That is the
 * inference PlantUML itself makes; participants are then declared by use
 * (PUML-136). */
export function isSequence(root: Node): boolean {
  const all: Node[] = [];
  const collect = (node: Node): void => {
    all.push(node);
    // a class's body is its own: nothing in it makes the diagram a sequence
    if (node.type !== "entity_body") node.namedChildren.forEach(collect);
  };
  collect(root);
  if (all.some((n) => n.type === "participant_declaration" || n.type === "frame_block")) return true;
  if (all.some((n) => CLASS_ONLY.has(n.type))) return false;
  const relations = all.filter((n) => n.type === "relation");
  return (
    relations.length > 0 &&
    relations.every((r) => {
      const op = r.childForFieldName("operator")?.text.trim() ?? "";
      // a relation the grammar only half reads (a use case's "(Login)") is not a message (w2:p23 on !83)
      return MESSAGE_ARROW.test(op) && /[<>\\/]/.test(op) && !r.namedChildren.some((c) => c.type === "ERROR");
    })
  );
}

const PARTICIPANT_KINDS = new Set([
  "participant", "actor", "boundary", "control", "entity",
  "database", "collections", "queue",
]);

/** Sequence mapping: statements claim rows in source order — messages,
 * `==` dividers and anchored notes each take one; frames span the rows
 * of their children (an empty frame still claims one). */
export function sequenceToIr(root: Node): RenderIr {
  const nodes: IrNode[] = [];
  const edges: IrEdge[] = [];
  const lifelineIds = new Map<string, string>();
  let title: string | undefined;
  let order = 0;
  let frameCounter = 0;
  let noteCounter = 0;
  let dividerCounter = 0;

  const strip = (s: string) => s.replace(/^"|"$/g, "");

  const ensureLifeline = (name: string, classifier?: string): string => {
    const existing = lifelineIds.get(name);
    if (existing) return existing;
    lifelineIds.set(name, name);
    nodes.push({
      id: name,
      kind: "lifeline",
      label: name,
      classifier: classifier ?? "participant",
    });
    return name;
  };

  const visit = (node: Node) => {
    switch (node.type) {
      case "diagram": {
        const name = node.childForFieldName("name");
        if (name) title = name.text.trim();
        break;
      }
      case "participant_declaration": {
        const kind = node.childForFieldName("kind")?.text ?? "participant";
        const name = strip(node.childForFieldName("name")?.text ?? "?");
        const alias = node.childForFieldName("alias");
        const id = alias ? strip(alias.text) : name;
        if (!lifelineIds.has(id)) {
          lifelineIds.set(id, id);
          lifelineIds.set(name, id);
          nodes.push({ id, kind: "lifeline", label: name, classifier: kind });
        }
        return;
      }
      case "relation": {
        const op = node.childForFieldName("operator")?.text.trim() ?? "";
        const core = op.replace(/\[[^\]]*\]/g, "");
        const reversed = core.startsWith("<");
        const left = strip(node.childForFieldName("left")?.text ?? "");
        const right = strip(node.childForFieldName("right")?.text ?? "");
        const from = ensureLifeline(
          lifelineIds.get(reversed ? right : left) ?? (reversed ? right : left),
        );
        const to = ensureLifeline(
          lifelineIds.get(reversed ? left : right) ?? (reversed ? left : right),
        );
        edges.push({
          from,
          to,
          kind: "message",
          label: node.childForFieldName("label")?.text.trim(),
          order: order++,
          dashed: /--|\.\./.test(core) || undefined,
        });
        return;
      }
      case "frame_block": {
        const kind = node.childForFieldName("kind")?.text ?? "group";
        const label = node.childForFieldName("label")?.text.trim();
        const frame: IrNode = {
          id: `frame-${++frameCounter}`,
          kind: "frame",
          label: label ? `${kind} ${label}` : kind,
          span: [order, order],
        };
        nodes.push(frame);
        const start = order;
        const dividers: { at: number; label: string }[] = [];
        for (const child of node.namedChildren) {
          if (child.type === "else_clause") {
            dividers.push({
              at: order,
              label: child.childForFieldName("label")?.text.trim() ?? "else",
            });
            for (const inner of child.namedChildren) visit(inner);
          } else {
            visit(child);
          }
        }
        if (order === start) order++; // an empty frame still shows
        frame.span = [start, order - 1];
        if (dividers.length > 0) frame.dividers = dividers;
        return;
      }
      case "divider": {
        const label = node.text.replace(/=+/g, "").trim();
        nodes.push({
          id: `divider-${++dividerCounter}`,
          kind: "divider",
          label,
          at: order++,
        });
        return;
      }
      case "note_statement": {
        const text = node.childForFieldName("text")?.text.trim();
        const body = node.namedChildren
          .filter((c) => c.type === "raw_line")
          .map((c) => c.text.trim());
        const target = node.childForFieldName("target");
        const anchorName = target
          ? strip(target.text.split(",")[0].trim())
          : undefined;
        nodes.push({
          id: `note-${++noteCounter}`,
          kind: "note",
          label: text ?? (body.length > 0 ? body.join("\n") : "note"),
          classifier: node.childForFieldName("position")?.text ?? "right",
          anchor: anchorName
            ? ensureLifeline(lifelineIds.get(anchorName) ?? anchorName)
            : undefined,
          at: order++,
        });
        return;
      }
    }
    for (const child of node.namedChildren) visit(child);
  };

  visit(root);
  return { ir: 1, title, nodes, edges };
}

/** Diagram kinds the frontend recognises but does not map (REQ-00021-1).
 * The grammar keeps their statements as raw lines (or activity nodes), so
 * the kind is read from those and the IR carries a notice instead of an
 * empty drawing. Note bodies and entity bodies are not scanned. */
const START_TAGS: Record<string, string> = {
  mindmap: "mindmap", gantt: "gantt", wbs: "work breakdown", json: "JSON", yaml: "YAML",
  salt: "salt wireframe", ditaa: "ditaa", dot: "dot", chronology: "chronology", regex: "regex",
};
const RAW_LINE_KINDS: [RegExp, string][] = [
  // the new activity syntax is structural (activity.ts); only the legacy
  // one (`if "test" then`, `-->[label] "action"`) is left as raw lines
  [/^(start|stop|fork|end ?fork|while|endwhile|repeat|endif|split|end ?split|detach|kill|backward)\b/, "legacy-syntax activity"],
  [/^if\s*\(/, "legacy-syntax activity"],
  [/^-+>\s*\[/, "legacy-syntax activity"],
  [/^(\[\*\]|state\b)/, "state"],
  [/^usecase\b/, "use case"],
  [/^(component|artifact)\b/, "component"],
  [/^(node|cloud|storage|hexagon)\b/, "deployment"],
];

export function notDrawnKind(root: Node): string | undefined {
  const tag = /@start(\w+)/.exec(root.text)?.[1];
  if (tag && tag !== "uml") return START_TAGS[tag] ?? tag;
  let found: string | undefined;
  const walk = (node: Node): void => {
    if (found) return;
    if (node.type === "activity_action" || node.type === "swimlane") {
      found = "activity";
      return;
    }
    if (node.type === "raw_line") {
      const line = node.text.trim();
      found = RAW_LINE_KINDS.find(([re]) => re.test(line))?.[1];
      return;
    }
    if (node.type === "ERROR" && /\[\*\]/.test(node.text)) {
      found = "state";
      return;
    }
    if (node.type === "note_statement" || node.type === "entity_body") return;
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
  return found;
}

/** The notice for a kind that is not drawn: the SVG says so instead of
 * leaving a blank, and the command line repeats it on stderr. */
export function notDrawnNotice(kind: string): string {
  const name = kind.charAt(0).toUpperCase() + kind.slice(1);
  return `${name} diagram: not drawn by plantuml-render (kept lossless).`;
}

export function diagramTitle(root: Node): string | undefined {
  const diagram = root.namedChildren.find((c) => c.type === "diagram");
  return diagram?.childForFieldName("name")?.text.trim() || undefined;
}

/** A PlantUML hyperlink on an entity head (REQ-00023-1): `[[url]]` or
 * `[[url{tooltip}]]`, structural since grammar 0.11. */
/**
 * `[[url]]`, `[[url{explanation}]]` and `[[{explanation}]]`.
 *
 * The third form is the one that carries no link at all: PlantUML writes a
 * tooltip that way, and an entity that explains itself without pointing
 * anywhere is the common case in a generated diagram. The grammar has always
 * parsed it; only this reader insisted on a URL first.
 */
export function hyperlink(text: string): { href?: string; title?: string } {
  const m = /^\[\[\s*([^\]{}\s][^\]{}]*?)?\s*(?:\{([^}]*)\})?\s*\]\]$/.exec(text.trim());
  if (!m || (!m[1] && !m[2])) return {};
  const title = m[2]?.trim();
  return { ...(m[1] ? { href: m[1] } : {}), ...(title ? { title } : {}) };
}

const PAGE_LINE = /^\s*(?:(left|center|right)\s+)?(title|header|footer|caption)\b\s*(.*)$/i;
const PAGE_END = /^\s*end\s*(title|header|footer|caption)\s*$/i;

/** Title, header, footer and caption of a diagram, any kind: the grammar
 * keeps them as raw lines (a one-liner) or a raw block (`title` … `end
 * title`). A literal `\n` breaks a line, as in PlantUML; a later one of
 * the same kind replaces an earlier one (PUML-130). */
export function pageOf(root: CstNode): IrPage | undefined {
  const diagram = root.type === "diagram" ? root : root.namedChildren.find((c) => c.type === "diagram");
  if (!diagram) return undefined;
  const page: IrPage = {};
  const put = (kind: string, align: string | undefined, lines: string[]) => {
    // a blank line inside a block stays, as PlantUML draws it; only blank
    // lines at its ends go (review of !73)
    const kept = lines.flatMap((l) => l.split("\\n")).map((l) => l.trim());
    while (kept.length && !kept[0]) kept.shift();
    while (kept.length && !kept.at(-1)) kept.pop();
    if (!kept.length) return;
    const line: IrPageLine = { lines: kept };
    if (align) line.align = align.toLowerCase() as IrPageLine["align"];
    page[kind.toLowerCase() as keyof IrPage] = line;
  };
  for (const c of diagram.namedChildren) {
    if (c.type === "raw_line") {
      const m = PAGE_LINE.exec(c.text.trimEnd());
      if (m && m[3].trim()) put(m[2], m[1], [m[3]]);
    } else if (c.type === "raw_block") {
      const rows = c.text.trimEnd().split("\n");
      const m = PAGE_LINE.exec(rows[0]);
      if (!m || m[3].trim() || !PAGE_END.test(rows.at(-1) ?? "")) continue;
      put(m[2], m[1], rows.slice(1, -1));
    }
  }
  return Object.keys(page).length ? page : undefined;
}

export function treeToIr(root: CstNode): RenderIr {
  // Title, header, footer and caption belong to every kind (PUML-130).
  const page = pageOf(root);
  const paged = (ir: RenderIr): RenderIr => (page ? { ...ir, page } : ir);
  if (isActivity(root)) return paged(activityToIr(root));
  if (isState(root)) return paged(stateToIr(root));
  const kind = notDrawnKind(root);
  if (kind) return paged({ ir: 1, title: diagramTitle(root), nodes: [], edges: [], notice: notDrawnNotice(kind) });
  if (isSequence(root)) return paged(sequenceToIr(root));
  const nodes: IrNode[] = [];
  const edges: IrEdge[] = [];
  const nodeIds = new Set<string>();
  const shortToId = new Map<string, string>();
  const pushNode = (node: IrNode): boolean => {
    // Same-named namespaces reopen the same namespace in PlantUML, and a
    // re-declared entity is the same entity: merge by id, first wins.
    if (nodeIds.has(node.id)) return false;
    nodeIds.add(node.id);
    nodes.push(node);
    return true;
  };
  let title: string | undefined;
  let noteCounter = 0;

  const strip = (s: string) => s.replace(/^"|"$/g, "");

  const entityName = (decl: Node): string => {
    const alias = decl.childForFieldName("alias");
    const name = decl.childForFieldName("name");
    return strip((alias ?? name)?.text ?? "?");
  };

  // Containers whose stereotype is BLOCK: their `<<in>>`/`<<out>>` children
  // are ports on the boundary, not boxes inside it.
  const blockContainers = new Set<string>();

  const visit = (node: Node, containerId: string | undefined) => {
    switch (node.type) {
      case "diagram": {
        const name = node.childForFieldName("name");
        if (name) title = name.text.trim();
        break;
      }
      case "namespace_block":
      case "package_block": {
        const nameNode = node.childForFieldName("name");
        const label = strip(nameNode?.text ?? "");
        const stereo = node.childForFieldName("stereotype")?.text.replace(/^<<|>>$/g, "").trim();
        // Dotted names open one container per segment: argos.toolkit.x
        // and argos.toolkit.y share the argos.toolkit box.
        let id = containerId;
        const segments = label.split(".");
        segments.forEach((segment, i) => {
          const segmentId = id ? `${id}.${segment}` : segment;
          pushNode({
            id: segmentId,
            kind: "container",
            label: segment,
            classifier: node.type === "package_block" ? "package" : "namespace",
            // Only the innermost segment is the declared container; the
            // outer ones are shared boxes that this declaration opened.
            ...(stereo && i === segments.length - 1 ? { stereotype: stereo } : {}),
            parent: id || undefined,
          });
          id = segmentId;
        });
        if (stereo === BLOCK && id) blockContainers.add(id);
        for (const child of node.namedChildren) visit(child, id);
        return;
      }
      case "class_declaration":
      case "interface_declaration":
      case "enum_declaration": {
        const label = entityName(node);
        const id = containerId ? `${containerId}.${label}` : label;
        shortToId.set(label, id);
        const stereotypeNode = node.childForFieldName("stereotype");
        const link = node.childForFieldName("link");
        const stereotype = stereotypeNode
          ? stereotypeNode.text.replace(/^<<|>>$/g, "").trim()
          : undefined;
        // Inside a block container there is no member syntax to carry a
        // port, so a child marked <<in>>/<<out>> is the boundary signal.
        const asPort = containerId && blockContainers.has(containerId)
          ? portDirection(stereotype)
          : undefined;
        if (asPort) {
          pushNode({ id, kind: "port", label, direction: asPort, parent: containerId });
          return;
        }
        // A block reads its members as ports on its boundary; every other
        // classifier reads them as it always has.
        const split = stereotype === BLOCK ? splitPorts(node) : undefined;
        pushNode({
          id,
          kind: "box",
          label,
          classifier: node.type.replace("_declaration", ""),
          abstract: node.children.some((c) => c.type === "abstract") || undefined,
          stereotype,
          ...(split ? split.rest : memberSections(node)),
          parent: containerId,
          ...(link ? hyperlink(link.text) : {}),
        });
        for (const port of split?.ports ?? []) {
          pushNode({ ...port, id: `${id}.${port.id}`, parent: id });
        }
        return;
      }
      case "relation": {
        const op = node.childForFieldName("operator")?.text.trim() ?? "";
        const decoded = decodeOperator(op);
        if (decoded) {
          // `A --> B : text [[url{explanation}]]` — the link rides at the end
          // of the label, which is where the grammar leaves it. Taken out, it
          // is the relation's link and its explanation; left in, it is
          // brackets printed on the drawing and a tooltip nobody gets.
          const written = node.childForFieldName("label")?.text.trim();
          const tail = written ? /\s*(\[\[[^\]]*\]\])$/.exec(written) : null;
          const link = tail ? hyperlink(tail[1]) : {};
          const label = tail ? written!.slice(0, tail.index).trim() || undefined : written;
          const left = strip(node.childForFieldName("left")?.text ?? "");
          const right = strip(node.childForFieldName("right")?.text ?? "");
          edges.push({
            from: decoded.swapped ? right : left,
            to: decoded.swapped ? left : right,
            kind: decoded.kind,
            label,
            ...link,
          });
        }
        return;
      }
      case "note_statement": {
        const text = node.childForFieldName("text")?.text.trim();
        const body = node.namedChildren
          .filter((c) => c.type === "raw_line")
          .map((c) => c.text.trim());
        const id = `note-${++noteCounter}`;
        pushNode({
          id,
          kind: "note",
          label: text ?? body[0] ?? "note",
          sections: body.length > 1 ? [body.slice(1)] : undefined,
          parent: containerId,
        });
        const target = node.childForFieldName("target");
        if (target) {
          edges.push({ from: id, to: strip(target.text), kind: "attachment" });
        }
        return;
      }
    }
    for (const child of node.namedChildren) visit(child, containerId);
  };

  visit(root, undefined);

  // A reference may also name an entity by a qualified tail — `o.A` for
  // `Top.o.A` — which is how a generated diagram addresses a child that an
  // include wrapped in a namespace. Every tail of every placed id is
  // indexed; a tail that two entities share resolves to nothing, because a
  // guess here silently wires the diagram to the wrong box.
  const byTail = new Map<string, string | null>();
  for (const id of nodeIds) {
    const parts = id.split(".");
    for (let i = 1; i < parts.length; i++) {
      const tail = parts.slice(i).join(".");
      byTail.set(tail, byTail.has(tail) ? null : id);
    }
  }
  // Relation endpoints reference short names; requalify to placed ids. The
  // declared name comes first — that is what a declaration registers — then
  // the qualified tail.
  const resolve = (ref: string): string =>
    nodeIds.has(ref) ? ref : (shortToId.get(ref) ?? byTail.get(ref) ?? ref);
  // `Block::port` addresses a port: the owner is requalified and the port
  // name appended, which is the id the port node was given.
  const requalify = (ref: string): string => {
    const at = ref.indexOf("::");
    if (at === -1) return resolve(ref);
    const owner = ref.slice(0, at);
    const port = ref.slice(at + 2);
    return `${resolve(owner)}.${port}`;
  };
  for (const edge of edges) {
    edge.from = requalify(edge.from);
    edge.to = requalify(edge.to);
  }

  // Relations alone draw nothing (the engine drops edges without both
  // ends); say so rather than hand back an empty frame (REQ-00021-1).
  if (nodes.length === 0 && edges.length > 0) {
    const n = edges.length;
    const notice = `Nothing drawn: ${n} relation${n === 1 ? "" : "s"} reference entities that are not declared in this diagram.`;
    return paged({ ir: 1, title, nodes, edges, notice });
  }
  return paged({ ir: 1, title, nodes, edges });
}

/** The stereotype that turns a classifier's members into boundary ports. */
export const BLOCK = "block";

const PORT_MEMBER = /^([+\-#~]\s*)?(in|out)\s+(\S.*)$/i;

/** `<<in>>` / `<<out>>`, the port marker a container's children can carry. */
export function portDirection(stereotype: string | undefined): "in" | "out" | undefined {
  const s = stereotype?.toLowerCase();
  return s === "in" || s === "out" ? s : undefined;
}
/** `ref : double` on a port line: the name addresses it, the type annotates it. */
const PORT_TYPE = /^([^:]+?)\s*:\s*(\S.*)$/;

/**
 * Split a block's members into ports and whatever is not one.
 *
 * `+ in ref` is a port; anything else stays an ordinary member, so a block
 * may still carry parameters beside its signals. Only the stereotype
 * decides that this reading applies at all — every other classifier is
 * untouched.
 */
export function splitPorts(decl: Node): {
  ports: IrNode[];
  rest: { sections?: string[][]; sectionKinds?: SectionKind[] };
} | undefined {
  const body = decl.childForFieldName("body");
  if (!body) return undefined;
  const ports: IrNode[] = [];
  const attrs: string[] = [];
  const methods: string[] = [];
  for (const member of body.namedChildren) {
    if (member.type !== "member") continue;
    const text = member.text.trim();
    const match = PORT_MEMBER.exec(text);
    const isMethod = member.namedChildren.some((c) => c.type === "method");
    if (match && !isMethod) {
      const direction = match[2].toLowerCase() === "in" ? "in" : "out";
      const typed = PORT_TYPE.exec(match[3].trim());
      const name = (typed ? typed[1] : match[3]).trim();
      ports.push({
        id: name,
        kind: "port",
        label: name,
        direction,
        // The signal type is too long to draw on a border marker, so it
        // rides as the tooltip instead of widening the block.
        ...(typed ? { title: `${name} : ${typed[2]}` } : {}),
      });
      continue;
    }
    (isMethod ? methods : attrs).push(text);
  }
  const compartments: [SectionKind, string[]][] = [
    ["attributes", attrs],
    ["methods", methods],
  ];
  const present = compartments.filter(([, lines]) => lines.length > 0);
  return {
    ports,
    rest: present.length
      ? {
          sections: present.map(([, lines]) => lines),
          sectionKinds: present.map(([kind]) => kind),
        }
      : {},
  };
}

export function memberSections(
  decl: Node,
): { sections: string[][]; sectionKinds: SectionKind[] } | undefined {
  const body = decl.childForFieldName("body");
  if (!body) return undefined;
  const attrs: string[] = [];
  const methods: string[] = [];
  for (const member of body.namedChildren) {
    if (member.type !== "member") continue;
    const text = member.text.trim();
    const isMethod = member.namedChildren.some((c) => c.type === "method");
    (isMethod ? methods : attrs).push(text);
  }
  // The grammar already told us which is which; keeping it is what lets a
  // consumer fold methods without counting compartments.
  const compartments: [SectionKind, string[]][] = [
    ["attributes", attrs],
    ["methods", methods],
  ];
  const present = compartments.filter(([, lines]) => lines.length > 0);
  if (present.length === 0) return undefined;
  return {
    sections: present.map(([, lines]) => lines),
    sectionKinds: present.map(([kind]) => kind),
  };
}
