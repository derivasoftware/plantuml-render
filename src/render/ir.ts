/**
 * render-IR: the engine's public input contract.
 *
 * The normative definition is schema/render-ir.schema.json; these types
 * mirror it and `validateIr` enforces it strictly — invalid IR is an
 * error, never a best-effort drawing.
 */

import compiledValidate from "./validate.gen.js";

export type NodeKind =
  | "box"
  | "container"
  | "port"
  | "note"
  | "lifeline"
  | "frame"
  | "divider"
  | "action"
  | "decision"
  | "start"
  | "end"
  | "bar";

export type EdgeKind =
  | "inheritance"
  | "realization"
  | "composition"
  | "aggregation"
  | "dependency"
  | "association"
  | "attachment"
  | "message"
  | "flow";

/** Navigation hooks a producer may attach to a node or an edge. */
export interface IrLinks {
  /** Link target; the engine wraps the element in `<a href>`. */
  href?: string;
  /** Tooltip; emitted as the element's `<title>`. */
  title?: string;
  /** References for a host page (reqs, code, tests, diagrams …), emitted
   * as `data-ref-<key>` attributes; a list joins with spaces. */
  refs?: Record<string, string | string[]>;
}

/** What a `sections` compartment holds. */
export type SectionKind = "attributes" | "methods";

/** Which way a signal crosses a block's boundary. */
export type PortDirection = "in" | "out";

/** Which edge of its block a port sits on. Derived from the direction when
 *  the producer says nothing: an input goes west, an output east. */
export type PortSide = "west" | "east" | "north" | "south";

export interface IrNode extends IrLinks {
  id: string;
  kind: NodeKind;
  /** Layout hint: lay this node out on the axis of the node with this id,
   * when both share a container. Never drawn; a consumer may ignore it
   * (PUML-135). */
  under?: string;
  /** Layout hint: lay this node out in the row of the node with this id,
   * after it, when both share a container; a flow edge between the two is
   * drawn straight across. Never drawn itself; a consumer may ignore it
   * (PUML-131). */
  beside?: string;
  /** Layout hint: lay this node out in the row of the node with this id,
   * ahead of it, as a note on its left (PUML-132). Otherwise as beside. */
  before?: string;
  label: string;
  classifier?: string;
  stereotype?: string;
  abstract?: boolean;
  sections?: string[][];
  /** What each `sections` compartment holds, in the same order. Absent when
   *  the compartments are not class members. Order alone cannot say it: a
   *  class with no attributes puts its methods first. */
  sectionKinds?: SectionKind[];
  /** `port` only: which way the signal crosses the boundary. */
  direction?: PortDirection;
  /** `port` only: the edge of the owning block it sits on. */
  side?: PortSide;
  parent?: string;
  /** Sequence row this node occupies (dividers, anchored notes). */
  at?: number;
  /** Lifeline id an anchored note attaches to. */
  anchor?: string;
  /** Inclusive [first, last] row range a frame covers. */
  span?: [number, number];
  /** Frame-internal section boundaries (else clauses). */
  dividers?: { at: number; label: string }[];
}

export interface IrEdge extends IrLinks {
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  /** Sequence row of a message; required when kind is "message". */
  order?: number;
  /** Dashed message core (responses, PlantUML `-->`). */
  dashed?: boolean;
  /** The colour the line and its arrowhead are drawn in, as PlantUML's
   * `-[#red]->` gives it: a colour name or a hex value (PUML-133). */
  color?: string;
}

/** One piece of page furniture: its lines, and where it sits across the
 * page (PlantUML's left / center / right). */
export interface IrPageLine {
  lines: string[];
  align?: "left" | "center" | "right";
}

/** What PlantUML draws around a diagram: title and header above, caption
 * and footer below (PUML-130). */
export interface IrPage {
  title?: IrPageLine;
  header?: IrPageLine;
  footer?: IrPageLine;
  caption?: IrPageLine;
}

export interface RenderIr {
  ir: 1;
  title?: string;
  /** A producer's message drawn inside the SVG: which diagram kind is not
   * drawn and why (REQ-00021-1). */
  notice?: string;
  /** Title, header, footer and caption, drawn around the content. */
  page?: IrPage;
  nodes: IrNode[];
  edges: IrEdge[];
}

export class IrValidationError extends Error {}

export function validateIr(value: unknown): RenderIr {
  if (!compiledValidate(value)) {
    const detail = (compiledValidate.errors ?? [])
      .map((e) => `${e.instancePath || "/"} ${e.message}`)
      .join("; ");
    throw new IrValidationError(`invalid render-IR: ${detail}`);
  }
  return value as RenderIr;
}
