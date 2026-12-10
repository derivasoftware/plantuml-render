# The render-IR contract

`plantuml-render --ir model.json` draws a JSON document instead of PlantUML
text. The schema (`render-ir.schema.json`, semver) has nodes of kind
`box | container | note | lifeline | frame | divider | action | decision |
start | end | bar` and edges of kind `inheritance | realization |
composition | aggregation | dependency | association | attachment |
message | flow`. A lifeline switches the document to the sequence layout;
an activity document is a flow graph of actions, decisions, bars and
start/end nodes joined by `flow` edges, and containers with classifier
`swimlane` become columns. Any producer that emits it — a generator over a design model, a script
over your own data — gets the
same deterministic SVG as PlantUML text does.

Determinism is the contract: same input, byte-identical SVG, so rendered
diagrams can be committed and diffed.

`notice` (optional, at the root) is a producer's message drawn inside the
SVG in a muted, dashed box: below the content, or alone when there is
nothing else. The bundled frontend uses it for the diagram kinds it does
not draw. A document with no nodes and no notice is drawn as "Nothing to
draw." rather than as an empty frame.

`page` (optional, at the root) holds what PlantUML draws around a diagram:
`title`, `header`, `footer` and `caption`, each `{ "lines": [...], "align":
"left" | "center" | "right" }` with `align` optional. The header is drawn
above at the right and the title centred under it; the caption is centred
below the drawing and the footer centred under the caption. The drawing
widens for a line longer than itself. The bundled frontend fills it from
`title`, `header`, `footer` and `caption` in every diagram kind. A document
without `page` draws exactly as before (contract v1, additive; 0.27.0).
The root `title` is not the same thing: it is the diagram's name (the one
after `@startuml`), the SVG's `<title>` and never drawn; `page.title` is
the title drawn above the diagram.

`under` (optional, on a node) is a layout hint, not a drawing: the node is
laid out on the axis of the node it names, when both share a container.
The bundled frontend sets it on what follows an if whose other branches
stop, so the flow comes back under the decision as in PlantUML. It is
never drawn, a consumer may ignore it, and a document without it lays out
as before (contract v1, additive; 0.28.0).

`beside` (optional, on a node) is a layout hint too: the node continues
the row of the node it names, after it, and a flow edge between the two is
drawn straight across. The bundled frontend sets it on each elseif
decision, so the chain reads on one row as in PlantUML. The renderer
honours it at the top level of a diagram; inside a container the chain
keeps its staircase (PUML-139). It is never drawn, a consumer may ignore
it, and a document without it lays out as before (contract v1, additive;
0.29.0).

`before` (optional, on a node) is the mirror of `beside`: the node sits in
the row of the node it names, ahead of it. The bundled frontend sets
`beside` on a note on the right (and on a floating note) and `before` on
a note on the left, so notes sit next to their node as in PlantUML. A
note on `top` or `bottom`, and one that names no side, is drawn on the
right (PUML-142). The
same limits apply: honoured at the top level, never drawn, ignorable, and
a document without it lays out as before (contract v1, additive; 0.30.0).

`color` (optional, on an edge) is the colour its line and arrowhead are
drawn in, as PlantUML's `-[#red]->` gives it: a colour name or a 3- or
6-digit hex value, nothing else (the schema says so, so no other text
reaches the SVG). Absent, the theme's edge colour, as before (contract v1,
additive; 0.31.0). A hollow arrowhead (a realisation's, an inheritance's)
keeps its outline in that colour and its inside in the box fill, as an
uncoloured one does, so it still reads as hollow (PUML-142).
