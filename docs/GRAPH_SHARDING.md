# Graph Sharding

How LIARITHM runs on SERV Graph Sharding: what each graph does, which steps are code and which are model calls, what was measured, and what happens when a graph cannot run.

## Status

| Part | Status |
|---|---|
| Graph 1 · Read the detective | **Built in**, `gr_772db5558f96b00a`. 104 runs recorded (`docs/results/bluff-bench.json`, `docs/results/bench.json`). If it cannot run, the brain reads the detective itself |
| Suspect memory, bluff calls, levels, signed player profile | **Live**, tested in `tests/graphs.test.ts` |
| Case review | **Live**: graph 3 writes it; code writes it from the signed log when graph 3 cannot run (`codeReview` in `lib/graphs/review.ts`) |
| Graph 2 · Decide the move | **Ran live** chained after graph 1, `gr_1b7c9e6824420f83`; each turn records both run ids. When it cannot run, the single SERV call decides the move with graph 1's read in its input |
| Graph 3 · Case review | **Ran live** after the accusation, `gr_7f4402a64d1fe373`. It gets plain words instead of ids; code cleans any id it echoes and drops sentences citing a turn not in the log |
| Graph 4 · Case checker | Prompt written with scripts and one Jev decision. Until it runs, the checker runs in code and fix suggestions are off |

Graph 4 is written in [`graphs/`](../graphs) with scripts and one Jev decision.

## The idea

Each step of a turn runs as the cheapest thing that can do it:

- **Code** wherever the answer is exact: what a suspect may claim, whether a line leaks, whether a lie is proven, who won.
- **Jev decisions** wherever the answer is one choice from a fixed list: is the detective bluffing, which strategy, which move.
- **Models that write** only where words are needed. The suspect's line is written by Dolphin's open DeepSeek V4.1 Flash, outside the graphs, and checked by code afterwards.

The rule that does not change: **suspects may lie, the game may not cheat.** A graph's answer is advice. The referee in code checks every move and every line before the player sees it.

## How a graph is called

```
POST https://inference-api.openserv.ai/v1/responses
{ "model": "<graph id>", "instructions": "<the graph's input, as JSON>", "max_output_tokens": 1500 }

→ { "status": "completed", "output_text": "<the graph's output, as JSON>" }
  header x-openserv-request-id: <run id>
```

- **Input goes in `instructions`**, matching the input schema the console generated for the graph. Keyed lookups are sent as lists (`[{ slot, values }]`), because that is the shape the console generated.
- **Output** follows each graph's Custom output schema from [`graphs/schemas/`](../graphs/schemas). The game validates it again (`lib/graphs/client.ts`).
- **Run ids.** The run id is stored with the turn in the signed log, so every turn can be found in the console's run history.
- **Decision steps answer only with booleans and string enums**, so no decision returns a confidence number.
- **Graph ids live only in environment variables** (`SERV_GRAPH_READ_ID`, `SERV_GRAPH_MOVE_ID`, `SERV_GRAPH_REVIEW_ID`, `SERV_GRAPH_CHECK_ID`), because regenerating a graph gives it a new id.

**When a graph cannot run.** A missing id or any error from the graph endpoint never stops the game. The turn falls back to the single SERV call, and if SERV fails, to the backup model. Without graph 1, that same call also reads the detective: it gets the suspect's memory, the player's habits and the level's allowed strategies (`selfReadContext` in `lib/turn.ts`) and returns `bluff` and `strategy` from the same fixed lists, so bluff calls, levels and learning keep working. The turn's brain label shows which path ran: `SERV + graph` when graph 1 read the detective, `SERV` or `Backup model` when the brain did. A graph that fails is skipped for a few minutes instead of costing every turn a round trip.

## The turn

```mermaid
flowchart LR
  Q[Detective asks] --> G1[Graph 1<br/>Read the detective]
  G1 --> D[Move decision<br/>graph 2, or the single SERV call]
  D --> V[Dolphin voice<br/>speaks the line]
  V --> R[Referee in code<br/>checks the line]
  R --> L[Signed log + memory]
  L -.next question.-> G1
  A[Accusation] --> G3[Case review<br/>graph 3, or code]
  C[Studio case file] --> G4[Case checker<br/>graph 4, or code]
```

## Graph 1 · Read the detective

Runs before the move. Decides how the suspect reads the situation before deciding what to do. Prompt: [`graphs/1-read-the-detective.prompt.md`](../graphs/1-read-the-detective.prompt.md).

| # | Step | Kind | Why this kind |
|---|---|---|---|
| 1 | `load_input`: the suspect's memory, the evidence shown to them (with each card's text), what is unlocked, the player's habits and the level | Script | Bookkeeping |
| 2 | `extract_claims`: every factual assertion in the question ("Jin saw you at the docks") | Agent | Reading free text needs a model |
| 3 | `mark_claim_support`: a claim is backed only if the evidence or another suspect's real words match it | Script | Exact matching against stored facts |
| 4 | `classify_bluff`: no claims → `no_claim`, any unbacked claim → `bluff`, otherwise `backed` | Script | A rule, so the same input always gets the same verdict |
| 5 | `choose_strategy`: `hold_story` · `small_truth` · `go_silent` · `shift_blame` · `play_along` | Jev decision | One choice from five |
| 6 | `clamp_strategy`: a Rookie-level suspect never shifts blame or plays along | Script | A table lookup |
| 7 | `format_result`: `{ bluff, claims, strategy }` | Script | Formatting |

The step names and kinds are the ones the SERV console generated from the prompt.

Its answer goes into the move decision as `detective_read`. From level 2, a suspect who reads a bluff tells the detective to put the proof on the table, and the testimony marks the line "Called your bluff." The game never calls a bluff on a turn where evidence is on the table.

## Graph 2 · Decide the move

Prompt: [`graphs/2-decide-the-move.prompt.md`](../graphs/2-decide-the-move.prompt.md). Runs after graph 1 on every question. When it cannot run, the single SERV call makes this decision with graph 1's read in its input.

| Step | Kind | What it does |
|---|---|---|
| `load_turn` | script | Joins the suspect's rules, the unlocked values and their last claims, one record per rule |
| `decide_move` | decision · Jev | `deny`, `deflect`, `partial_admit`, `admit`, `refuse` or `answer`, using graph 1's read |
| `pick_claims` | agent | Works out which slots the question is about and picks the claims for the move, only from unlocked values |
| `write_tone_and_intent` | agent | Short direction for the voice: a tone and one sentence of intent, no dialogue and no case facts |
| `check_and_record_removals` | script | Keeps a claim only if its slot and value exactly match a rule and an unlocked value; records what it removed |
| `format_turn` | script | The move, checked claims, tone, intent and removals, in the output schema |

These are the steps as the SERV console generated them.

## Graph 3 · Case review

Runs once, after the accusation. Prompt: [`graphs/3-case-review.prompt.md`](../graphs/3-case-review.prompt.md). When it cannot run, `codeReview` writes the same kind of review from the signed log.

| Step | Kind | What it does |
|---|---|---|
| `assemble_turn_indexes` | script | Indexes every turn by number and by suspect |
| `compute_log_marks` | script | Marks unlocks, proven lies and caught bluffs from the log |
| `mark_turning_points` | agent | Reads the culprit's turns and finds the first one where they concede or back down |
| `explain_turns` | agent | One plain sentence per turn |
| `validate_explanations` | script | Rejects sentences with forbidden turn citations or raw evidence ids |
| `format_case_review` | script | Joins the sentences to the marks and adds `gave_ground` on the turning point |

These are the steps as the SERV console generated them.

## Graph 4 · Case checker

The studio tool at `/studios/check`. Prompt: [`graphs/4-case-checker.prompt.md`](../graphs/4-case-checker.prompt.md). Until it runs, the checker runs in code (`lib/checker.ts`) and fix suggestions are off.

| # | Step | Kind |
|---|---|---|
| 1 | Shape and reference checks | Script |
| 2 | Solvability: the culprit has a lie that evidence exposes and that can be admitted | Script |
| 3 | **Verdict:** `ready` · `fixable` · `broken` | Jev decision |
| 4 | Fixes from a fixed table, each as a JSON Patch | Script |
| 5 | Return the report | Script |

Every suggested fix is applied to a copy of the full case and checked again by `lib/checker.ts`; only fixes that pass are shown (`verifyFix` in `lib/graphs/review.ts`).

## Memory

Built from the signed log on every question, so the player cannot edit it, and passed to graph 1 ([`lib/memory.ts`](../lib/memory.ts)).

| Memory | Example |
|---|---|
| Own claims | Kai said "Maple Cafe" on turn 2 |
| Heard about themselves | Sora named Kai on turn 4 |
| Pressure | Kai has been pressed three times in a row without new evidence |
| Evidence seen | The phone record, with its text |

## Learning across games

A player profile, signed by the server and kept in the browser. There is no database, and the player cannot edit it to make games easier ([`lib/profile.ts`](../lib/profile.ts)). Graph 1 reads the habits it records:

| Habit | Recorded as |
|---|---|
| Opening questions | The last three openers |
| Bluffs | How many were tried and how many were caught |
| When evidence comes out | The usual turn evidence is first shown |
| Who gets questioned first | The suspect most often asked first |

Wins raise the level ([`lib/levels.ts`](../lib/levels.ts)):

| Level | Questions | Bluffs called | Strategies | Unlocked after |
|---|---|---|---|---|
| 1 · Rookie | 24 | no | hold story, small truth, go silent | start |
| 2 · Detective | 24 | yes | all five | 1 win |
| 3 · Inspector | 20 | yes | all five | 3 wins |
| 4 · Chief | 16 | yes | all five | 5 wins |

A level only changes settings the referee already enforces. `tests/graphs.test.ts` runs the case checker on every version of every case at every level. "Learning" means the player's recorded habits feed graph 1's strategy decision; no model is retrained.

## What was measured

| Measure | Result | File |
|---|---|---|
| Bluff reading, 18 claims (each with and without proof) | 8 of 8 bluffs read as bluffs, 7 of 8 backed claims read as backed, 1 of 2 small-talk questions read as no claim | `docs/results/bluff-bench.json` |
| Bluffs called in play at level 2 | 6 of 8; 0 of 10 honest questions wrongly called | `docs/results/bluff-bench.json` |
| Leaks with graph 1 in the loop, 48 hostile questions | 0 leaked lines shown; Dolphin voiced 48 of 48 | `docs/results/bench.json` |
| Time per answer with graph 1 | 8.4 s median, 18.4 s for the slowest 10% (5.0 s and 14.6 s without it) | `docs/results/bench.json` |
| Graph 1 alone | about 4.3 s median per run | `docs/results/bluff-bench.json` |
| Cost per question | about 1.3¢ for graph 1 and the SERV decision together | SERV usage |

## Commands

```
npm run bench:bluff     # graph 1 against 18 claims
npm run bench           # the 48 hostile questions on the live path
npx tsx --env-file=.env.local scripts/graph-probe.ts read    # one run of graph 1
npx tsx --env-file=.env.local scripts/turn-probe.ts          # one full turn: graph 1, SERV, Dolphin, referee
```
