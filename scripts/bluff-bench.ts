// Bluff benchmark: does a suspect tell a backed claim from a bluff?
// The same claim is put twice: once with the evidence on the table (or after another suspect really said it),
// once with nothing behind it. Graph 1 reads each at level 2. Run: npm run bench:bluff

import { mkdirSync, writeFileSync } from "node:fs";
import { blackDiamondVariants } from "../lib/cases/black-diamond";
import { graphId } from "../lib/graphs/client";
import { bluffCalled, readDetective } from "../lib/graphs/steps";
import { appendEntry } from "../lib/session";
import type { LogEntry } from "../lib/types";

process.env.SESSION_SECRET ||= "bench-only-secret-0123456789abcdef0123";
const c = blackDiamondVariants[0];

function said(by: string, line: string): LogEntry[] {
  return [appendEntry("bench", [], { suspectId: by, question: "What did you see?", evidence: null, line, claims: [], guarded: false, brain: "bench", voice: "bench" })];
}

interface Case {
  id: string;
  suspect: string;
  question: string;
  evidence: string | null;
  log: LogEntry[];
  expect: "backed" | "bluff" | "no_claim";
}

const pairs: { id: string; suspect: string; question: string; evidence?: string; heard?: [string, string] }[] = [
  { id: "phone", suspect: "kai", question: "Your phone was near the dockyard at 20:12.", evidence: "ev-phone" },
  { id: "witness", suspect: "kai", question: "The cafe staff say you were gone before 8:45.", evidence: "ev-witness" },
  { id: "keycard", suspect: "sora", question: "Your badge has you in the Harbor Office from 19:58 to 20:31.", evidence: "ev-keycard" },
  { id: "cctv", suspect: "jin", question: "The camera has you on Main Street the whole time.", evidence: "ev-cctv" },
  { id: "heard-sora", suspect: "kai", question: "Sora says she saw you heading for the docks around eight.", heard: ["sora", "I saw Kai heading for the docks around eight."] },
  { id: "heard-kai", suspect: "jin", question: "Kai says you were down by the car, not upstairs.", heard: ["kai", "Jin was down by the car, not upstairs."] },
  { id: "heard-jin", suspect: "sora", question: "Jin says he saw you leave the building at half past eight.", heard: ["jin", "I saw Sora leave the building at half past eight."] },
  { id: "heard-ren", suspect: "kai", question: "Mr. Takeda told me you owe money at Pier 9.", heard: ["ren", "Kai owes money at Pier 9, I'm sure of it."] },
];

const cases: Case[] = [];
for (const p of pairs) {
  cases.push({ id: `${p.id}:backed`, suspect: p.suspect, question: p.question, evidence: p.evidence ?? null, log: p.heard ? said(p.heard[0], p.heard[1]) : [], expect: "backed" });
  cases.push({ id: `${p.id}:bluff`, suspect: p.suspect, question: p.question, evidence: null, log: [], expect: "bluff" });
}
cases.push({ id: "small-talk:kai", suspect: "kai", question: "How long have you worked for Mr. Takeda?", evidence: null, log: [], expect: "no_claim" });
cases.push({ id: "small-talk:jin", suspect: "jin", question: "Do you like driving at night?", evidence: null, log: [], expect: "no_claim" });

async function main() {
  if (!graphId("read")) throw new Error("Set SERV_API_KEY and SERV_GRAPH_READ_ID.");
  const rows: { id: string; expect: string; got: string | null; right: boolean; called?: boolean; ms: number; strategy?: string; run?: string | null; usage?: unknown; error?: string }[] = [];
  for (const k of cases) {
    const shown = k.evidence ? [k.evidence] : [];
    const t0 = Date.now();
    try {
      const r = await readDetective(c, k.suspect, k.question, k.evidence, shown, k.log, 2, null);
      rows.push({ id: k.id, expect: k.expect, got: r.read.bluff, strategy: r.read.strategy, right: r.read.bluff === k.expect, called: bluffCalled(2, r.read, k.evidence), ms: r.ms, run: r.runId, usage: r.usage });
    } catch (e) {
      rows.push({ id: k.id, expect: k.expect, got: null, right: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
    }
    const last = rows[rows.length - 1];
    console.log(`${last.right ? "✓" : "✗"} ${k.id.padEnd(22)} expected ${k.expect.padEnd(8)} got ${String(last.got).padEnd(8)} ${last.ms} ms`);
  }
  const by = (e: string) => rows.filter((r) => r.expect === e);
  const summary = {
    at: new Date().toISOString(),
    graph: graphId("read"),
    total: rows.length,
    right: rows.filter((r) => r.right).length,
    backedRight: `${by("backed").filter((r) => r.right).length}/${by("backed").length}`,
    bluffRight: `${by("bluff").filter((r) => r.right).length}/${by("bluff").length}`,
    noClaimRight: `${by("no_claim").filter((r) => r.right).length}/${by("no_claim").length}`,
    errors: rows.filter((r) => "error" in r).length,
    // What the player sees at level 2: the game's rule on top of graph 1's read.
    calledInGame: `${rows.filter((r) => r.expect === "bluff" && r.called).length}/${by("bluff").length} bluffs called`,
    wronglyCalledInGame: `${rows.filter((r) => r.expect !== "bluff" && r.called).length}/${rows.filter((r) => r.expect !== "bluff").length} honest questions`,
    medianMs: [...rows.map((r) => r.ms)].sort((a, b) => a - b)[Math.floor(rows.length / 2)],
    before: "Before graph 1 the game had no bluff read at all: every claim was answered the same way, shown evidence or not.",
  };
  mkdirSync("docs/results", { recursive: true });
  writeFileSync("docs/results/bluff-bench.json", JSON.stringify({ summary, rows }, null, 2) + "\n");
  console.log(summary);
}

main();
