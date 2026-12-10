# Graph 4 · Case checker · console prompt

In the console: **Graphs → New graph**, paste everything between the two lines, keep the agent model on `gpt-6-luna`, name it, click **Generate**. When it is ready, open the graph's details → **Output schema** → Custom, and paste [`schemas/4-case-checker.json`](schemas/4-case-checker.json).

---

You are **Case checker** for a detective game. A studio sends a case file. You prove whether it can be won from its own evidence, and suggest fixes that are checked before they are returned.

The input is JSON: a case file `{ id, title, turnLimit, slots: [{id, values: {valueId: {label, aliases}}}], suspects: [{id, rules: [{slot, cover, truth, admitAfter}], forbidden}], evidence: [{id, fixes: [{slot, value}]}], truth: {culprit, facts} }`.

Follow these steps in order.

**Step 1 — Shape and references.** Every id is unique; every rule names a defined slot and defined values; every `admitAfter` names defined evidence; the culprit is a suspect; the turn limit is a whole number from 4 to 200; there are at least two suspects; no slot belongs to two suspects. List each failure as `{code, at, message}`.

**Step 2 — Solvability.** Each evidence fix must agree with the truth. No evidence may contradict an honest answer (cover equals truth). The culprit must have at least one lie (cover differs from truth) that some evidence fixes to the truth, and that lie must have a non-empty `admitAfter`. No forbidden word may be the suspect's own cover story. List failures the same way.

**Step 3 — Suggest fixes.** Using a small model, for each failure write one plain-English fix and a JSON patch that would apply it (for example, add an evidence fix, or add an `admitAfter`).

**Step 4 — Verify the fixes.** Apply each patch to a copy of the case and run steps 1 and 2 again. Keep only the patches after which that failure is gone and no new failure appears.

**Step 5 — Format.** Return JSON: `{ ok, issues: [{code, at, message}], provable_lies: [{suspect, slot, evidence}], fixes: [{issue, fix, patch, verified: true}] }`.

---

Expected sharding: steps 1, 2, 4 and 5 → **Script** nodes; step 3 → **Agent** node on `gpt-6-luna`.
