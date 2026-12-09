# State corpus

State diagrams share the flow layout of activity diagrams, its cycle
breaking included (PUML-128), so they are part of the same regression set:
`tests/integration/activity-corpus.test.ts` draws each one twice and checks
that nothing sits above its start. `plantuml/` holds PlantUML's drawing of
each, the reference to compare against by eye.

- `01-review-cycle`: a back-transition between two states.
- `02-retry`: a loop that leaves a branch and returns to the first state.
- `03-composite`: a loop at the top level and one inside a composite state
  (the inner one is still drawn upside down: PUML-138).
