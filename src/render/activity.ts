/**
 * Activity frontend (spike PUML-53): tree-sitter CST of the new activity
 * syntax → render-IR flow graph. Statements are folded in source order
 * with a frontier of open flows: every new node receives the frontier's
 * flows (with their branch labels) and becomes the frontier itself.
 * if/elseif/else, switch, while, repeat, fork/join, split, swimlanes,
 * partitions, notes and labelled arrows are mapped; the rest is skipped.
 */

import type { CstNode } from "./frontend-core.js";
import { type IrEdge, type IrNode, type RenderIr } from "./ir.js";

type Node = CstNode;

const ACTIVITY_TYPES = new Set([
  "activity_action", "activity_control", "activity_arrow", "if_block", "while_block",
  "repeat_block", "fork_block", "split_block", "switch_block", "partition_block", "swimlane",
]);

/** A diagram is an activity diagram when any activity statement is
 * structural in its tree (grammar ≥ 0.11 parses the control flow). */
export function isActivity(root: Node): boolean {
  const walk = (node: Node): boolean => {
    if (ACTIVITY_TYPES.has(node.type)) return true;
    if (node.type === "note_statement" || node.type === "entity_body") return false;
    return node.namedChildren.some(walk);
  };
  return walk(root);
}

interface Open {
  from: string;
  label?: string;
}

export const paren = (s: string | undefined) => (s ?? "").replace(/^\(/, "").replace(/\)$/, "").trim();
export const actionText = (s: string) =>
  s.replace(/^#\S+/, "").replace(/^:/, "").replace(/[;|<>/\]}]\s*$/, "").trim();

/** The colour an arrow operator names, `-[#red]->` or `-[#FF0000,dashed]->`,
 * as a colour name or a hex value; undefined when it names none (PUML-133). */
export function arrowColor(operator: string): string | undefined {
  const inside = /\[([^\]]*)\]/.exec(operator)?.[1] ?? "";
  for (const part of inside.split(/[,;]/)) {
    const m = /^\s*#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[A-Za-z]+)\s*$/.exec(part);
    if (m) return /^(?:[0-9a-fA-F]{3}){1,2}$/.test(m[1]) ? `#${m[1]}` : m[1].toLowerCase();
  }
  return undefined;
}

export function activityToIr(root: Node): RenderIr {
  const nodes: IrNode[] = [];
  const edges: IrEdge[] = [];
  const counters = new Map<string, number>();
  const nextId = (kind: string) => {
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    return `${kind}-${n}`;
  };
  let open: Open[] = [];
  let pendingLabel: string | undefined;
  /** The colour an arrow like `-[#red]->` gives the next edge (PUML-133). */
  let pendingColor: string | undefined;
  /** The decision whose axis the next node returns to (PUML-135). */
  let pendingUnder: string | undefined;
  let lane: string | undefined;
  const lanes = new Map<string, string>();
  const parents: string[] = [];
  let last: string | undefined;
  /** A floating note's block, while its lines are read (PUML-132). */
  let floating: { side?: string; lines: string[] } | undefined;
  /** A note with every line of it, on the side PlantUML puts it: beside
   * the node before it on its right (the default), ahead of it on its
   * left; attached to that node unless it floats. */
  const note = (lines: string[], side: string | undefined, attached: boolean) => {
    const id = nextId("note");
    const place = last ? (side === "left" ? { before: last } : { beside: last }) : {};
    nodes.push({ id, kind: "note", label: lines.join("\n") || "note", parent: parents.at(-1) ?? lane, ...place });
    if (last && attached) edges.push({ from: id, to: last, kind: "attachment" });
  };
  const loops: { exits: Open[] }[] = [];
  let title: string | undefined;

  const connect = (targets: Open[], to: string) => {
    for (const o of targets) {
      const label = [o.label, pendingLabel].filter(Boolean).join(" ") || undefined;
      edges.push({ from: o.from, to, kind: "flow", label, ...(pendingColor ? { color: pendingColor } : {}) });
    }
    pendingLabel = undefined;
    pendingColor = undefined;
  };
  const add = (kind: IrNode["kind"], label: string, extra: Partial<IrNode> = {}): string => {
    const id = nextId(extra.classifier ?? kind);
    const under = pendingUnder;
    pendingUnder = undefined;
    nodes.push({ id, kind, label, parent: parents.at(-1) ?? lane, ...(under ? { under } : {}), ...extra });
    connect(open, id);
    open = [{ from: id }];
    last = id;
    return id;
  };
  /** Where the flows left by a branch construct rejoin: a merge diamond
   * (an unlabelled decision) when more than one survives, as PlantUML draws
   * it; a lone survivor runs on, and none leaves the flow closed (PUML-129). */
  const merge = (ends: Open[], decision?: string, branches = 0) => {
    open = ends;
    if (ends.length > 1) add("decision", "", { classifier: "merge" });
    // A lone survivor of several branches comes back under its decision, as
    // PlantUML draws it, instead of running on down its branch (PUML-135).
    else if (decision && ends.length === 1 && branches > 1 && ends[0].from !== decision) pendingUnder = decision;
  };
  const branchLabels = (node: Node) => node.namedChildren.filter((c) => c.type === "branch_label");
  const fieldLabel = (node: Node) => {
    const l = node.childForFieldName("label");
    return l ? paren(l.text) || undefined : undefined;
  };
  /** A loop's exit label: the branch label other than its `is (...)` one.
   * Compared by position: the CST hands out a fresh object per fetch, so
   * identity never matches and the `is` label was taken for the exit too
   * ("sí" on both edges, PUML-128). */
  const exitLabel = (node: Node) => {
    const again = node.childForFieldName("label");
    const same = (l: Node) => (l.startIndex !== undefined ? l.startIndex === again?.startIndex : l.text === again?.text);
    return branchLabels(node).filter((l) => !same(l)).map((l) => paren(l.text)).pop() || undefined;
  };
  const statementsOf = (node: Node) => node.namedChildren.filter((c) => !["condition", "branch_label", "action_text", "identifier", "string", "color", "fork_label", "lane_text"].includes(c.type));

  // a floating note's block that no `end note` closes ends at the next
  // statement, or at the diagram's end, with the lines it has (PUML-142)
  const closeFloating = (): void => {
    if (floating && floating.lines.length) note(floating.lines, floating.side, false);
    floating = undefined;
  };
  const visit = (node: Node): void => {
    const endsNote = node.type === "activity_control" && /^end\s*note$/i.test(node.text.trim());
    if (floating && node.type !== "raw_line" && node.type !== "diagram" && !endsNote) closeFloating();
    switch (node.type) {
      case "diagram": {
        const name = node.childForFieldName("name");
        if (name) title = name.text.trim();
        for (const c of node.namedChildren) visit(c);
        return;
      }
      case "activity_control": {
        // a floating note's block ends at `end note`, which the grammar reads
        // as the `end` control (PUML-132)
        if (floating && /^end\s*note$/i.test(node.text.trim())) {
          note(floating.lines, floating.side, false);
          floating = undefined;
          return;
        }
        const word = node.text.trim().split(/\s+/)[0];
        if (word === "start") add("start", "");
        else if (word === "stop" || word === "end") {
          add("end", "", { classifier: word });
          open = [];
        } else if (word === "kill" || word === "detach") open = [];
        else if (word === "break" && loops.length) {
          loops[loops.length - 1].exits.push(...open);
          open = [];
        }
        return;
      }
      case "activity_action": {
        const text = node.childForFieldName("text")?.text ?? node.text;
        add("action", actionText(text));
        return;
      }
      case "activity_arrow": {
        const l = node.childForFieldName("label")?.text.replace(/;\s*$/, "").trim();
        if (l) pendingLabel = l;
        const color = arrowColor(node.namedChildren.find((c) => c.type === "arrow_operator")?.text ?? "");
        if (color) pendingColor = color;
        return;
      }
      case "if_block": {
        const decision = add("decision", paren(node.childForFieldName("condition")?.text));
        const ends: Open[] = [];
        open = [{ from: decision, label: fieldLabel(node) }];
        for (const c of node.namedChildren) {
          if (c.type === "elseif_clause" || c.type === "else_clause") continue;
          if (c.type === "condition" || c.type === "branch_label") continue;
          visit(c);
        }
        ends.push(...open);
        let previous = decision;
        let elseTaken = false;
        for (const c of node.namedChildren) {
          if (c.type === "elseif_clause") {
            open = [{ from: previous }];
            // PlantUML draws an elseif chain on one row (PUML-131).
            const d = add("decision", paren(c.childForFieldName("condition")?.text), { beside: previous });
            open = [{ from: d, label: fieldLabel(c) }];
            for (const s of statementsOf(c)) visit(s);
            ends.push(...open);
            previous = d;
          } else if (c.type === "else_clause") {
            open = [{ from: previous, label: fieldLabel(c) }];
            for (const s of statementsOf(c)) visit(s);
            ends.push(...open);
            elseTaken = true;
          }
        }
        if (!elseTaken) ends.push({ from: previous });
        const branches = 1 + node.namedChildren.filter((c) => c.type === "elseif_clause" || c.type === "else_clause").length + (elseTaken ? 0 : 1);
        merge(ends, decision, branches);
        return;
      }
      case "switch_block": {
        const decision = add("decision", paren(node.childForFieldName("condition")?.text));
        const ends: Open[] = [];
        for (const c of node.namedChildren) {
          if (c.type !== "case_clause") continue;
          open = [{ from: decision, label: paren(c.childForFieldName("condition")?.text) || undefined }];
          for (const s of statementsOf(c)) visit(s);
          ends.push(...open);
        }
        merge(ends, decision, node.namedChildren.filter((c) => c.type === "case_clause").length);
        return;
      }
      case "while_block": {
        const decision = add("decision", paren(node.childForFieldName("condition")?.text));
        const labels = branchLabels(node);
        const again = fieldLabel(node);
        const exit = exitLabel(node);
        loops.push({ exits: [] });
        open = [{ from: decision, label: again }];
        for (const s of statementsOf(node)) visit(s);
        connect(open, decision);
        merge([{ from: decision, label: exit }, ...loops.pop()!.exits]);
        return;
      }
      case "repeat_block": {
        const first = nodes.length;
        loops.push({ exits: [] });
        const init = node.childForFieldName("action");
        // The way back enters the loop at its top: the first action when the
        // repeat names one (`repeat :ask;`), else a diamond of its own, never
        // whatever preceded the loop (a fork's bar, PUML-129).
        if (init) add("action", actionText(init.text));
        else add("decision", "", { classifier: "merge" });
        const body = statementsOf(node).filter((s) => !(s.type === "activity_action" && s.childForFieldName("direction")));
        const backward = statementsOf(node).filter((s) => s.type === "activity_action" && s.childForFieldName("direction"));
        for (const s of body) visit(s);
        const entry = nodes[first]?.id;
        const decision = add("decision", paren(node.childForFieldName("condition")?.text));
        const labels = branchLabels(node);
        const again = fieldLabel(node);
        const exit = exitLabel(node);
        open = [{ from: decision, label: again }];
        for (const s of backward) visit(s);
        if (entry) connect(open, entry);
        merge([{ from: decision, label: exit }, ...loops.pop()!.exits]);
        return;
      }
      case "fork_block": {
        const fork = add("bar", "", { classifier: "fork" });
        const branches: Node[][] = [[]];
        for (const c of node.namedChildren) {
          if (c.type === "fork_again") branches.push(statementsOf(c));
          else if (c.type !== "fork_label") branches[0].push(c);
        }
        const ends: Open[] = [];
        for (const branch of branches) {
          open = [{ from: fork }];
          for (const s of branch) visit(s);
          ends.push(...open);
        }
        if (/end\s+merge\s*$/.test(node.text.trim())) merge(ends);
        else {
          open = ends;
          add("bar", "", { classifier: "join" });
        }
        return;
      }
      case "split_block": {
        // PlantUML draws a split as a line its branches leave from and one
        // they meet at: thin bars, not fork bars (PUML-133)
        add("bar", "", { classifier: "split" });
        const base = open;
        const branches: Node[][] = [[]];
        for (const c of node.namedChildren) {
          if (c.type === "split_again") branches.push(statementsOf(c));
          else branches[0].push(c);
        }
        const ends: Open[] = [];
        for (const branch of branches) {
          open = base;
          for (const s of branch) visit(s);
          ends.push(...open);
        }
        open = ends;
        if (ends.length > 0) add("bar", "", { classifier: "split" });
        return;
      }
      case "partition_block": {
        const name = node.childForFieldName("name")?.text.replace(/^"|"$/g, "") ?? "partition";
        const id = nextId("partition");
        nodes.push({ id, kind: "container", label: name, classifier: "partition", parent: parents.at(-1) ?? lane });
        parents.push(id);
        for (const s of statementsOf(node)) visit(s);
        parents.pop();
        return;
      }
      case "swimlane": {
        const text = node.childForFieldName("name")?.text ?? node.text;
        const name = text.split("|").filter((s) => s.trim() && !s.trim().startsWith("#")).pop()?.trim() ?? "lane";
        let id = lanes.get(name);
        if (!id) {
          id = nextId("lane");
          lanes.set(name, id);
          nodes.push({ id, kind: "container", label: name, classifier: "swimlane" });
        }
        lane = id;
        return;
      }
      case "note_statement": {
        const text = node.childForFieldName("text")?.text.trim();
        const body = node.namedChildren.filter((c) => c.type === "raw_line").map((c) => c.text.trim());
        const side = node.namedChildren.find((c) => c.type === "note_position")?.text.trim().toLowerCase();
        note(text !== undefined ? [text] : body, side, true);
        return;
      }
      case "raw_line": {
        // The grammar leaves a floating note as raw lines (PUML-132): one
        // line, or a block closed by `end note`. It sits beside what comes
        // before it, joined to nothing.
        const line = node.text.trim();
        if (floating) {
          if (/^end\s*note$/i.test(line)) {
            note(floating.lines, floating.side, false);
            floating = undefined;
          } else floating.lines.push(line);
          return;
        }
        const m = /^floating\s+note(?:\s+(left|right|top|bottom))?\s*(?::\s*(.*))?$/i.exec(line);
        if (!m) return;
        if (m[2] !== undefined) note([m[2].trim()], m[1]?.toLowerCase(), false);
        else floating = { side: m[1]?.toLowerCase(), lines: [] };
        return;
      }
      default:
        return;
    }
  };

  visit(root.namedChildren.find((c) => c.type === "diagram") ?? root);
  closeFloating();
  return { ir: 1, title, nodes, edges };
}
