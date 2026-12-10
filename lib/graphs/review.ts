// Graph 3 (case review) and graph 4 (case checker fixes): inputs built in code, answers checked in code.

import { checkCase, type Issue } from "../checker";
import { findContradictions } from "../referee";
import type { CaseFile, LogEntry } from "../types";
import { runGraph, validateCheck, validateReview, type ReviewOut } from "./client";

export function reviewInput(c: CaseFile, log: LogEntry[], shownAll: string[]) {
  const lies = findContradictions(c, log, shownAll);
  const seen = new Map<string, Set<string>>();
  const unlocked = new Set<string>();
  const unlocks: { turn: number; suspect: string; slot: string; by_evidence: string }[] = [];
  for (const e of log) {
    if (!e.evidence) continue;
    const s = seen.get(e.suspectId) ?? new Set<string>();
    s.add(e.evidence);
    seen.set(e.suspectId, s);
    for (const r of c.suspects.find((x) => x.id === e.suspectId)?.rules ?? []) {
      const k = `${e.suspectId}|${r.slot}`;
      if (!unlocked.has(k) && r.cover !== r.truth && r.admitAfter.includes(e.evidence)) {
        unlocked.add(k);
        unlocks.push({ turn: e.i + 1, suspect: e.suspectId, slot: r.slot, by_evidence: e.evidence });
      }
    }
  }
  return {
    culprit: c.suspects.find((s) => s.id === c.truth.culprit)?.name ?? c.truth.culprit,
    turns: log.map((e) => ({
      turn: e.i + 1,
      suspect: e.suspectId,
      question: e.question.slice(0, 300),
      evidence_shown: e.evidence ? [e.evidence] : [],
      read: e.read ? { bluff: e.read.bluff, strategy: e.read.strategy } : { bluff: "unknown", strategy: "unknown" },
      move: e.read?.move ?? "unknown",
      claims: e.claims,
      line: e.line.slice(0, 400),
      proven_lies: lies.filter((l) => l.entry === e.i).map((l) => ({ slot: l.slot, evidence: l.evidenceId })),
    })),
    unlocks,
  };
}

/** Keeps only explanations of turns that happened, and drops any sentence that cites a turn that did not. */
export function keepGrounded(out: ReviewOut, log: LogEntry[]): ReviewOut {
  const turns = new Set(log.map((e) => e.i + 1));
  let dropped = out.dropped;
  const kept = out.turns.filter((t) => {
    const cited = Array.from(t.why.matchAll(/\[(\d+)\]/g), (m) => Number(m[1]));
    const ok = turns.has(t.turn) && cited.every((n) => turns.has(n)) && t.why.trim().length > 0;
    if (!ok) dropped += 1;
    return ok;
  });
  return { turns: kept, dropped };
}

export async function reviewCase(c: CaseFile, log: LogEntry[], shownAll: string[]) {
  const run = await runGraph("review", reviewInput(c, log, shownAll), validateReview, 150_000);
  return { review: keepGrounded(run.output, log), runId: run.runId, ms: run.ms };
}

// ---------------------------------------------------------------- graph 4: suggested fixes, verified by the real checker

type Op = { op: "add" | "replace" | "remove"; path: string; value?: unknown };

/** A small JSON Patch (RFC 6902) applier for add, replace and remove. Returns null when a patch does not apply. */
export function applyPatch(doc: unknown, ops: unknown): unknown | null {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 20) return null;
  const root = structuredClone(doc) as Record<string, unknown>;
  for (const raw of ops as Op[]) {
    if (!raw || typeof raw.path !== "string" || !["add", "replace", "remove"].includes(raw.op)) return null;
    const parts = raw.path.split("/").slice(1).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    if (!parts.length) return null;
    let cur: unknown = root;
    for (const p of parts.slice(0, -1)) {
      if (cur === null || typeof cur !== "object") return null;
      cur = Array.isArray(cur) ? cur[Number(p)] : (cur as Record<string, unknown>)[p];
    }
    if (cur === null || typeof cur !== "object") return null;
    const last = parts[parts.length - 1];
    if (Array.isArray(cur)) {
      const i = last === "-" ? cur.length : Number(last);
      if (!Number.isInteger(i) || i < 0 || i > cur.length) return null;
      if (raw.op === "add") cur.splice(i, 0, raw.value);
      else if (i >= cur.length) return null;
      else if (raw.op === "replace") cur[i] = raw.value;
      else cur.splice(i, 1);
    } else {
      const o = cur as Record<string, unknown>;
      if (raw.op !== "add" && !(last in o)) return null;
      if (raw.op === "remove") delete o[last];
      else o[last] = raw.value;
    }
  }
  return root;
}

const issueKey = (i: Issue) => `${i.code}|${i.at}`;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Graph 4's generated input schema keeps only what the checker needs, with keyed lookups as lists. */
export function toCheckShape(input: unknown) {
  const c = obj(input);
  return {
    id: String(c.id ?? ""),
    title: String(c.title ?? ""),
    turnLimit: Number(c.turnLimit ?? 0),
    slots: arr(c.slots).map((s) => ({
      id: String(obj(s).id ?? ""),
      values: Object.entries(obj(obj(s).values)).map(([valueId, v]) => ({ valueId, label: String(obj(v).label ?? ""), aliases: arr(obj(v).aliases).map(String) })),
    })),
    suspects: arr(c.suspects).map((s) => ({
      id: String(obj(s).id ?? ""),
      rules: arr(obj(s).rules).map((r) => ({ slot: String(obj(r).slot ?? ""), cover: String(obj(r).cover ?? ""), truth: String(obj(r).truth ?? ""), admitAfter: arr(obj(r).admitAfter).map(String) })),
      forbidden: arr(obj(s).forbidden).map(String),
    })),
    evidence: arr(c.evidence).map((e) => ({ id: String(obj(e).id ?? ""), fixes: arr(obj(e).fixes).map((f) => ({ slot: String(obj(f).slot ?? ""), value: String(obj(f).value ?? "") })) })),
    truth: { culprit: String(obj(c.truth).culprit ?? ""), facts: Object.entries(obj(obj(c.truth).facts)).map(([slot, value]) => ({ slot, value: String(value) })) },
  };
}

/** Writes a patched graph-4-shaped case back onto the full case, so the real checker can judge it. */
export function fromCheckShape(original: unknown, shaped: unknown): unknown {
  const o = structuredClone(obj(original));
  const s = obj(shaped);
  o.turnLimit = s.turnLimit;
  const slotsById = new Map(arr(o.slots).map((x) => [obj(x).id, obj(x)]));
  o.slots = arr(s.slots).map((x) => {
    const base = slotsById.get(obj(x).id) ?? { id: obj(x).id, label: String(obj(x).id) };
    return { ...base, values: Object.fromEntries(arr(obj(x).values).map((v) => [obj(v).valueId, { label: obj(v).label, aliases: obj(v).aliases }])) };
  });
  const suspectsById = new Map(arr(o.suspects).map((x) => [obj(x).id, obj(x)]));
  o.suspects = arr(s.suspects).map((x) => ({ ...(suspectsById.get(obj(x).id) ?? {}), id: obj(x).id, rules: obj(x).rules, forbidden: obj(x).forbidden }));
  const evidenceById = new Map(arr(o.evidence).map((x) => [obj(x).id, obj(x)]));
  o.evidence = arr(s.evidence).map((x) => ({ ...(evidenceById.get(obj(x).id) ?? { title: obj(x).id, lines: [], image: null }), id: obj(x).id, fixes: obj(x).fixes }));
  const truth = obj(s.truth);
  o.truth = { ...obj(o.truth), culprit: truth.culprit, facts: Object.fromEntries(arr(truth.facts).map((f) => [obj(f).slot, obj(f).value])) };
  return o;
}

/** A fix is kept only if, applied to a copy of the case, the real checker reports fewer issues and no new one. */
export function verifyFix(input: unknown, before: Issue[], patch: string): boolean {
  let ops: unknown;
  try {
    ops = JSON.parse(patch);
  } catch {
    return false;
  }
  // Graph 4 patches its own shape of the case; that is converted back before the real checker runs.
  const shaped = applyPatch(toCheckShape(input), Array.isArray(ops) ? ops : [ops]);
  if (!shaped) return false;
  const patched = fromCheckShape(input, shaped);
  const after = checkCase(patched).issues;
  const had = new Set(before.map(issueKey));
  return after.length < before.length && after.every((i) => had.has(issueKey(i)));
}

export async function suggestFixes(input: unknown, issues: Issue[]) {
  const run = await runGraph("check", toCheckShape(input), validateCheck, 150_000);
  const fixes = run.output.fixes.map((f) => ({ issue: f.issue, fix: f.fix, verified: verifyFix(input, issues, f.patch) }));
  return { fixes: fixes.filter((f) => f.verified), offered: fixes.length, runId: run.runId, ms: run.ms };
}
