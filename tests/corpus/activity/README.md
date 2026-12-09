# Activity corpus

One diagram per construct of the activity syntax: if/elseif/else, switch, repeat (with `backward` and `break`), while, fork and `end merge`, split, partitions, swimlanes, notes, `kill`/`detach`, title and page furniture, nesting, and arrow labels. `00-owner-a.puml` is the Owner's report that started PUML-127.

`plantuml/` holds what PlantUML draws for each file (`plantuml -tpng`). It is the reference this renderer is compared against, by eye, before and after a change.

`tests/integration/activity-corpus.test.ts` renders every file here. A new construct or a reported defect adds its diagram here, and the reference beside it.
