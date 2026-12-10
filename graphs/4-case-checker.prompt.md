# Graph 4 · Case checker · console prompt

In the console: **Graphs → New graph**, paste everything between the two lines, keep the agent model on `gpt-6-luna`, name it `liarithm-case-checker`, click **Generate**. When it is ready, open the graph's details → **Output schema** → Custom, and paste [`schemas/4-case-checker.json`](schemas/4-case-checker.json).


This graph has **no agent step**: one Jev decision and scripts, so it runs within a small balance. (SERV reserves $10.24 per run before starting any graph with an agent step.)

---

You are **Case checker** for a detective game. A studio sends a case file. You prove whether it can be won from its own evidence, and propose fixes from a fixed table. No step writes free text.

The input is JSON: a case file `{ id, title, turnLimit, slots: [{ id, values: [{ valueId, label, aliases: [string] }] }], suspects: [{ id, rules: [{ slot, cover, truth, admitAfter: [string] }], forbidden: [string] }], evidence: [{ id, fixes: [{ slot, value }] }], truth: { culprit, facts: [{ slot, value }] } }`.

Follow these steps in order.

**Step 1 — Shape and references (script).** Every id is unique; every rule names a defined slot and defined values; every `admitAfter` names defined evidence; the culprit is a suspect; the turn limit is a whole number from 4 to 200; there are at least two suspects; no slot belongs to two suspects. List each failure as `{ code, at, message }` with codes DUPLICATE_ID, UNKNOWN_SLOT, UNKNOWN_VALUE, UNKNOWN_EVIDENCE, UNKNOWN_CULPRIT, TURN_LIMIT, TOO_FEW_SUSPECTS, SLOT_OWNED_TWICE.

**Step 2 — Solvability (script).** Each evidence fix must agree with the truth facts (FACT_MISMATCH). No evidence may contradict an honest answer, where cover equals truth (HONEST_CONTRADICTED). The culprit must have a lie (cover differs from truth) that some evidence fixes to the truth (NO_PROVABLE_LIE), and that lie must have a non-empty `admitAfter` (LIE_NEVER_ADMITTED). No forbidden word may be the suspect's own cover label (FORBIDDEN_IS_COVER). List every provable lie as `{ suspect, slot, evidence }`.

**Step 3 — Decide the verdict (decision).** Choose exactly one of `ready` (no failures), `fixable` (every failure has a code in the fix table below), `broken` (some failure has no table entry).

**Step 4 — Fixes (script, fixed table).** For each failure, write `fix` and a JSON Patch string `patch` against the input's shape: TURN_LIMIT → "Set the turn limit to 24." `[{"op":"replace","path":"/turnLimit","value":24}]`; LIE_NEVER_ADMITTED for suspect i, rule j → "Let the evidence that proves this lie unlock the admission." `[{"op":"replace","path":"/suspects/i/rules/j/admitAfter","value":[<ids of evidence that fix this slot to the truth>]]`; NO_PROVABLE_LIE → "Add evidence that fixes the culprit's lie to the truth." with an `add` to `/evidence/-` of `{ "id": "ev-fix", "fixes": [{ "slot": <culprit's first lie slot>, "value": <its truth> }] }`; FACT_MISMATCH for evidence i, fix k → "Make this evidence agree with the truth." `[{"op":"replace","path":"/evidence/i/fixes/k/value","value":<truth value>}]`. Any other code gets no fix.

**Step 5 — Format (script).** Return JSON: `{ ok: <verdict is ready>, issues: [{ code, at, message }], provable_lies: [{ suspect, slot, evidence }], fixes: [{ issue, fix, patch, verified: true }] }`.

---

Expected sharding: step 3 → **Decision (Jev)** node; steps 1, 2, 4 and 5 → **Script** nodes. No agent node.
