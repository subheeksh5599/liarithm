# Graph Sharding

How LIARITHM runs on SERV Graph Sharding: what each graph does, which steps are code and which are model calls, what was measured, and what happens when a graph cannot run.

## Status

| Part | Status |
|---|---|
| Graph 1 · Read the detective | **Built in**, `gr_772db5558f96b00a`. Ran on 104 benchmark questions (`docs/results/bluff-bench.json`, `docs/results/bench.json`). SERV reserves $1.28 before each run; while the balance is below that, the game skips it and SERV decides alone |
| Suspect memory, bluff calls, levels, signed player profile | **Live**, tested in `tests/graphs.test.ts` |
| Case review | **Live**, written by code from the signed log (`codeReview` in `lib/graphs/review.ts`). Graph 3 takes over when it can run |
| Graph 2 · Decide the move | Prompt written with scripts and one Jev decision. Until it runs, the single SERV call decides the move, with graph 1's read in its input |
| Graph 3 · Case review | Prompt written with scripts and one Jev decision. Until it runs, code writes the review |
| Graph 4 · Case checker | Prompt written with scripts and one Jev decision. Until it runs, the checker runs in code and fix suggestions are off |

**Why graphs 2 to 4 are not running.** Their first versions had an agent step (a model writing text). SERV reserves the worst-case cost of a run before starting it: $10.24 for a graph with an agent step, $1.28 for graph 1, whose one agent step only extracts claims. Every request above the project's balance is refused with HTTP 402 before anything runs, and nothing is charged. The prompts in [`graphs/`](../graphs) are now rewritten with no agent step.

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

**When a graph cannot run.** A missing id, 402 (balance below the reservation), 404, 409 or 502 never stops the game. The turn falls back to the single SERV call, and if SERV fails, to the backup model. Without graph 1, that same call also reads the detective: it gets the suspect's memory, the player's habits and the level's allowed strategies (`selfReadContext` in `lib/turn.ts`) and returns `bluff` and `strategy` from the same fixed lists, so bluff calls, levels and learning keep working. The turn's brain label shows which path ran: `SERV + graph` when graph 1 read the detective, `SERV` or `Backup model` when the brain did. A graph refused for credit is skipped for 10 minutes instead of costing every turn a round trip.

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

Prompt: [`graphs/2-decide-the-move.prompt.md`](../graphs/2-decide-the-move.prompt.md). Until it runs, the single SERV call makes this decision with graph 1's read in its input.

| # | Step | Kind |
|---|---|---|
| 1 | Load the unlocked values and the suspect's last claims | Script |
| 2 | **Move:** `deny` · `deflect` · `partial_admit` · `admit` · `refuse` · `answer` | Jev decision |
| 3 | Pick the claims for the move, only from values unlocked right now | Script |
| 4 | Tone and intent for the voice, from fixed tables by move and strategy | Script |
| 5 | Drop any claim the suspect does not own or has not unlocked | Script |
| 6 | Return `{ move, claims, tone, intent }` | Script |

## Graph 3 · Case review

Runs once, after the accusation. Prompt: [`graphs/3-case-review.prompt.md`](../graphs/3-case-review.prompt.md). Until it runs, `codeReview` writes the same kind of review from the signed log.

| # | Step | Kind |
|---|---|---|
| 1 | Assemble the turns from the signed log | Script |
| 2 | Mark turning points: proven lies, unlocks, the culprit giving ground, bluffs caught | Script |
| 3 | **How was the case won?** `proven` · `cornered` · `guessed` | Jev decision |
| 4 | One sentence per turning point from fixed templates, at most five, plus a closing sentence | Script |
| 5 | Drop any sentence that cites a turn not in the log | Script |
| 6 | Return the review | Script |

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
| Credit used | 86 questions through graph 1 and the SERV decision used $1.09, about 1.3¢ a question | SERV balance before and after |

## Commands

```
npm run bench:bluff     # graph 1 against 18 claims
npm run bench           # the 48 hostile questions on the live path
npx tsx --env-file=.env.local scripts/graph-probe.ts read    # one run of graph 1
npx tsx --env-file=.env.local scripts/turn-probe.ts          # one full turn: graph 1, SERV, Dolphin, referee
```
