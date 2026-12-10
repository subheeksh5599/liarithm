# Graph Sharding plan

**Status.**

| Part | Status |
|---|---|
| Graph 1 · Read the detective | **built in**, `gr_772db5558f96b00a`; ran on 104 benchmark questions (`docs/results/bluff-bench.json`, `docs/results/bench.json`). SERV reserves $1.28 before each run; below that balance the game skips it |
| Memory, bluff calls, levels, signed player profile | **live**, `tests/graphs.test.ts` |
| Graph 2 · Decide the move | prompt rewritten without an agent step; until it runs, the single SERV call decides the move with graph 1's read |
| Graph 3 · Case review | prompt rewritten without an agent step; until it runs, code writes the review from the signed log |
| Graph 4 · Case checker | prompt rewritten without an agent step; until it runs, fix suggestions are off |

The first versions of graphs 2 to 4 had an agent step. SERV reserves $10.24 before starting any run with one, which was above this project's balance, so every request was refused before it ran (HTTP 402). Graph 1 has no agent step and costs under $0.01 a run.

## The goal

Move LIARITHM's main operations onto SERV Graph Sharding, so every step runs as the cheapest thing that can do it:

- **Code** wherever the answer is exact: what a suspect may claim, whether a line leaks, whether a lie is proven, who won.
- **Jev decisions** wherever the answer is one choice from a fixed list: the suspect's move, their strategy, whether the detective is bluffing.
- **Agents** only where text must be written, each on the smallest model that does it well.

On top of the graphs, two new features that make the game better, not just rebuilt:

1. **Suspects remember.** Each suspect keeps a memory of the game: what they have claimed, what evidence they have seen, and what others have said about them. Bluff them and they can call it.
2. **Suspects learn you.** Across games they learn your habits (your openers, your bluffs, when you show evidence, who you accuse first). Each game is harder to win, and every game can still be won.

The rule that does not change: **suspects may lie, the game may not cheat.** The referee in code stays the last word on every move and every line.

## How a graph is called

A graph built in the SERV console has an id (`gr_…`). The game calls it like a model:

```
POST https://inference-api.openserv.ai/v1/responses
{ "model": "<graph id>", "instructions": "<the graph's input, as JSON>" }

→ { "status": "completed", "output_text": "<the graph's output, as JSON>" }
  header x-openserv-request-id: <run id>
```

What the console guide says, and how it shapes the design:

- **Step kinds.** Agent steps write and run on the graph's model (`gpt-6-luna` by default) or a model pinned to the step. Decision steps run on Jev and answer **only with booleans and string enums**, so no decision here returns a confidence number. Script steps run generated JavaScript in a sandbox with no network and **cost nothing**.
- **Input goes in `instructions`.** User messages are ignored and streaming returns 400.
- **Output schema.** Each graph gets a Custom output schema from [`graphs/schemas/`](../graphs/schemas), so every finished run follows it. The game still validates it.
- **Run ids.** `x-openserv-request-id` is the run id. The game stores it with each log entry, and the case review links every turn to its run in the console, where each step's input, output and cost is recorded.
- **Errors.** 402 (balance too low), 404 (graph not found), 409 (graph needs regenerating) and 502 (run failed) all fall back to the current single SERV call, with the reason logged.
- **Regenerating a graph gives it a new id**, so ids live only in environment variables, never in code.
- A run visits **at most 50 steps**. Every graph below stays under 20. The step list of each graph is kept in `lib/graphs/layouts.ts`, copied from the console with the date it was read.
- A graph's output is advice. The game parses it against a schema and runs the referee on it again before anything reaches the player.
- If a graph id is not configured, the game falls back to the current single SERV call, so the live game never breaks while graphs are being built.

## The four graphs

```mermaid
flowchart LR
  Q[Detective asks] --> G1[Graph 1<br/>Read the detective]
  G1 --> G2[Graph 2<br/>Decide the move]
  G2 --> V[Dolphin voice<br/>speaks the line]
  V --> R[Referee in code<br/>checks the line]
  R --> L[Signed log + memory]
  L -.next question.-> G1
  A[Accusation] --> G3[Graph 3<br/>Case review]
  C[Studio case file] --> G4[Graph 4<br/>Case checker]
```

Graphs 1 and 2 run on every question, and 1 feeds 2. Graph 3 reads the log both of them produced. Graph 4 is the studio tool.

The **voice stays outside the graphs.** Graph agents use SERV's model catalogue; the voice is Dolphin's open DeepSeek V4.1 Flash, called by the game after graph 2 decides the move, then checked by the referee in code.

### Graph 1 · Read the detective

Runs on every question. Decides how the suspect reads the situation before deciding what to say.

| # | Step | Kind | Why this kind |
|---|---|---|---|
| 1 | Load the suspect's memory, the evidence shown to them, the values unlocked for them, and the player's tactic profile | Code | Bookkeeping |
| 2 | List the claims in the question ("Jin saw you", "your phone was at the docks") and match each to the log and the evidence | Code | Exact matching against stored facts |
| 3 | **Is the detective bluffing?** `backed` · `bluff` · `no_claim` | Jev decision | One choice from three, from structured inputs |
| 4 | **Strategy:** `hold_story` · `shift_blame` · `small_truth` · `go_silent` · `play_along` | Jev decision | One choice from five |
| 5 | Clamp the strategy to the difficulty level (a level-1 suspect never uses `shift_blame`) | Code | A table lookup |
| 6 | Return `{ bluff, claims, strategy }` | Code | Formatting |

Console prompt: [`graphs/1-read-the-detective.prompt.md`](../graphs/1-read-the-detective.prompt.md)

### Graph 2 · Decide the move

Runs on every question, after graph 1.

| # | Step | Kind | Why this kind |
|---|---|---|---|
| 1 | Load the suspect's rules: cover story, truth, which evidence unlocks which admission, forbidden words | Code | Bookkeeping |
| 2 | **Move:** `deny` · `deflect` · `partial_admit` · `admit` · `refuse` · `answer` | Jev decision | One choice from six, given the strategy, the bluff verdict and what is unlocked |
| 3 | Pick the claims for the move from the values unlocked right now | Code | Exact: only allowed values are offered |
| 4 | **Tone and intent** for the voice (two or three words, one sentence) | Agent · `gpt-6-luna` | Short text, smallest model |
| 5 | Referee: drop any claim the suspect does not own or has not unlocked | Code | The guarantee; never a model |
| 6 | Return `{ move, claims, tone, intent }` | Code | Formatting |

Console prompt: [`graphs/2-decide-the-move.prompt.md`](../graphs/2-decide-the-move.prompt.md)

### Graph 3 · Case review

Runs once, after the accusation. Answers "why did they say that?" for every turn.

| # | Step | Kind | Why this kind |
|---|---|---|---|
| 1 | Assemble the signed log: each turn's question, evidence, move, strategy, bluff verdict and claims | Code | Bookkeeping |
| 2 | Mark each turn's turning points: first unlock, first proven lie, each caught bluff | Code | Exact, from the log |
| 3 | **Explain each turn** in one plain sentence ("Kai held his story because the phone record had not been shown yet") | Agent · `gpt-6-luna` | Writing |
| 4 | Reject any sentence that cites a turn, evidence or rule that is not in the log | Code | Exact check |
| 5 | Return the review | Code | Formatting |

Console prompt: [`graphs/3-case-review.prompt.md`](../graphs/3-case-review.prompt.md)

### Graph 4 · Case checker

The studio tool at `/studios/check`, moved onto a graph.

| # | Step | Kind | Why this kind |
|---|---|---|---|
| 1 | Shape and reference checks | Code | The existing `lib/checker.ts` rules |
| 2 | Solvability: the culprit has a lie that evidence exposes and can be pushed to admit | Code | Exact |
| 3 | **Suggest a fix** in plain words for each failing rule | Agent · `gpt-6-luna` | Writing |
| 4 | Apply each suggested fix to a copy of the case and run steps 1–2 again; keep only fixes that pass | Code | Exact |
| 5 | Return the report with the verified fixes | Code | Formatting |

Console prompt: [`graphs/4-case-checker.prompt.md`](../graphs/4-case-checker.prompt.md)

## Memory

Kept by the game in code, sealed into the session token so the player cannot edit it, and passed to graph 1 on every question.

| Memory | Example | Used for |
|---|---|---|
| Own claims | Kai said "Maple Cafe" on turn 2 | Staying consistent; a suspect never contradicts their own claim unless evidence forces it |
| Evidence seen | Kai was shown the phone record on turn 5 | What is unlocked |
| Heard about themselves | Sora told the detective she saw a man in a grey coat | Telling a real accusation from a bluff |
| What they think the detective knows | Kai believes the detective has the café bill | Strategy |

File: `lib/memory.ts`. Tests: `tests/memory.test.ts`.

## Learning across games

A player profile, carried as a signed token in the browser (no database, cannot be edited to make games easier):

| Habit | How it is used |
|---|---|
| Favourite opening questions | Suspects have a smoother answer ready |
| Bluffs, and how many were caught | Suspects challenge unbacked claims sooner |
| When evidence is usually shown | Suspects hold their story longer before giving ground |
| Who is accused first | That suspect is more often a decoy |

| Level | What changes | Unlocked after |
|---|---|---|
| 1 | Today's game: tells, and suspects give ground when shown the right evidence | start |
| 2 | Suspects check bluffs against memory | 1 win |
| 3 | Suspects admit only when the evidence is put to them directly; 20 questions instead of 24 | 3 wins |
| 4 | Innocents lie about small things more convincingly; 16 questions | 5 wins |

A level only changes settings the referee already enforces. Every version of every case still passes the case checker at every level; `tests/levels.test.ts` proves it.

"Learning" here means memory of the player's play feeding the strategy decision. No model is retrained.

Files: `lib/profile.ts`, `lib/levels.ts`.

## What gets measured

Every number is produced by a script and committed with its full log, like the existing benchmarks.

| Measure | How | File |
|---|---|---|
| Move decision: Jev step vs today's single SERV call | Same 50 questions through both: median time, cost, and how often a repeated question gets the same move | `scripts/graph-bench.ts` → `docs/results/graph-bench.json` |
| Bluff detection | 40 claims put to suspects, half backed by the log, half bluffs: how many are read correctly, before and after memory | `scripts/bluff-bench.ts` → `docs/results/bluff-bench.json` |
| Games get harder | A scripted player using the same tactics plays 5 games: questions needed to win each one | `scripts/learning-bench.ts` → `docs/results/learning-bench.json` |
| Same answer to the same question | The console's **Consistency** view on the Jev steps, after **Simulate** runs (up to 20 inputs × 50 repeats) | console screenshot + `docs/results/graph-bench.json` |
| Leaks stay at zero | The existing 48 hostile questions, re-run on the graph path | `scripts/bench.ts` → `docs/results/bench.json` |
| Cost per game | Graph run cost from the measured runs, per graph | `docs/results/graph-bench.json` |

## Build order

1. **Graph client** (`lib/graphs/client.ts`): call a graph, parse its output, fall back to the current SERV call when no id is set. Tests with a stubbed endpoint.
2. **Memory** (`lib/memory.ts`), sealed into the session.
3. **Graphs 1 and 2** live on every question, behind `SERV_GRAPH_READ_ID` and `SERV_GRAPH_MOVE_ID`.
4. **Bluff benchmark** and **graph benchmark**.
5. **Player profile and levels**, with the levels test.
6. **Graph 3, case review**, shown after the accusation with a link to each run in the console.
7. **Graph 4, case checker**, on `/studios/check`.
8. **Learning benchmark**, README section, judges page, X post with the console screenshots.

Steps 1–4 already meet the round's main criterion: graphs run the main operation, and more than one graph is used.

## What has to happen in the console

1. Open the console → v3 beta → Graph Sharding → new graph.
2. Paste each prompt from `graphs/`, check that the steps came out as the kinds listed above, and fix any step that did not.
3. Copy each graph id into the environment:

| Variable | Graph |
|---|---|
| `SERV_GRAPH_READ_ID` | 1 · Read the detective |
| `SERV_GRAPH_MOVE_ID` | 2 · Decide the move |
| `SERV_GRAPH_REVIEW_ID` | 3 · Case review |
| `SERV_GRAPH_CHECK_ID` | 4 · Case checker |

4. Screenshot each graph for the README and the X post.
5. Find the organization id for the submission form. The console does not show it; ask support@openserv.ai.

## Risks

| Risk | What we do |
|---|---|
| Two graph calls per question make answers slow | Measured in `graph-bench`. If the median goes over 8 s, graphs 1 and 2 merge into one graph (three graphs in total) |
| The console shards a step differently from the plan | Fix it in the console and record the real step list in `lib/graphs/layouts.ts`; the README shows the real graph, not the plan |
| More suspect freedom means more ways to leak | The referee stays the last step and the leak benchmark must stay at 0 of 48 before the graph path goes live |
| A level makes a case unwinnable | `tests/levels.test.ts` runs the case checker on every version at every level |
| Graph id missing or the graph endpoint down | The game falls back to the current single SERV call |
