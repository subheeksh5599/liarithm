// The game's graph steps. Each builds a graph's input from the signed log, runs the graph, and hands the
// answer back to plain code. A graph's answer is advice: the referee checks it again before anything is shown.

import { allowedValues } from "../referee";
import { evidenceSeen, suspectMemory } from "../memory";
import { clampStrategy, LEVELS, type Level } from "../levels";
import type { Habits } from "../profile";
import type { CaseFile, LogEntry, Move, TurnRead } from "../types";
import { runGraph, validateMove, validateRead, type ReadOut } from "./client";

/** The console generated a strict input schema per graph; slot lookups travel as arrays of { slot, values }. */
export const unlockedList = (u: Record<string, string[]>) => Object.entries(u).map(([slot, values]) => ({ slot, values }));

export function readInput(c: CaseFile, suspectId: string, question: string, evidence: string | null, shown: string[], log: LogEntry[], level: Level, habits: Habits | null) {
  const s = c.suspects.find((x) => x.id === suspectId)!;
  const memory = suspectMemory(c, log, suspectId);
  return {
    suspect: { id: s.id, name: s.name },
    question,
    evidence_shown_now: evidence,
    // The card's own text rides in the title, so the graph can match a question's words to the evidence.
    evidence_seen: evidenceSeen(c, shown).map((e) => ({ id: e.id, title: `${e.title}: ${c.evidence.find((x) => x.id === e.id)!.lines.join(". ")}`, facts: e.facts.map((f) => ({ slot: f.slot, value: f.value })) })),
    memory: {
      own_claims: memory.own_claims,
      // What another suspect said about this one, word for word, under the slot "said".
      heard_about_me: memory.heard_about_me.map((h) => ({ turn: h.turn, from: h.from, slot: "said", value: h.said })),
    },
    unlocked: unlockedList(allowedValues(c, suspectId, shown)),
    profile: {
      bluffs_tried: habits?.bluffs_tried ?? 0,
      bluffs_caught: habits?.bluffs_caught ?? 0,
      usual_evidence_turn: habits?.usual_evidence_turn ?? 0,
      openers: habits?.openers ?? [],
    },
    level,
  };
}

export async function readDetective(...args: Parameters<typeof readInput>) {
  const level = args[6];
  const run = await runGraph("read", readInput(...args), validateRead, 90_000);
  const read: ReadOut = { ...run.output, strategy: clampStrategy(level, run.output.strategy) };
  return { read, runId: run.runId, ms: run.ms, usage: run.usage };
}

export function moveInput(c: CaseFile, suspectId: string, question: string, read: Pick<ReadOut, "bluff" | "strategy">, shown: string[], log: LogEntry[]) {
  const s = c.suspects.find((x) => x.id === suspectId)!;
  const last = new Map<string, string>();
  for (const e of log) if (e.suspectId === suspectId) for (const cl of e.claims) last.set(cl.slot, cl.value);
  return {
    suspect: { id: s.id, name: s.name, role: s.role, manner: s.manner },
    question,
    read: { bluff: read.bluff === "bluff", strategy: read.strategy },
    rules: s.rules.map((r) => ({ slot: r.slot, cover: r.cover, truth: r.truth, admit_after: r.admitAfter })),
    unlocked: unlockedList(allowedValues(c, suspectId, shown)),
    forbidden: s.forbidden,
    last_claims: Array.from(last, ([slot, value]) => ({ slot, value })),
  };
}

/** The line a suspect is told to deliver when they call the detective's bluff. */
export const CALL_BLUFF = "The detective is claiming something they have not shown you. Call the bluff: tell them to put it on the table or stop guessing.";

/** A bluff is only called at level 2 and up, and never on a turn where the detective has evidence on the table. */
export function bluffCalled(level: Level, read: Pick<ReadOut, "bluff" | "strategy">, evidenceShownNow: string | null = null): boolean {
  return LEVELS[level].callsBluffs && read.bluff === "bluff" && read.strategy !== "play_along" && !evidenceShownNow;
}

export async function decideWithGraph(c: CaseFile, suspectId: string, question: string, read: Pick<ReadOut, "bluff" | "strategy">, shown: string[], log: LogEntry[], level: Level) {
  const run = await runGraph("move", moveInput(c, suspectId, question, read, shown, log), validateMove, 90_000);
  const called = bluffCalled(level, read);
  const move: Move = {
    move: run.output.move,
    claims: run.output.claims,
    tone: run.output.tone || "guarded",
    intent: called ? `${run.output.intent} ${CALL_BLUFF}`.trim() : run.output.intent,
  };
  const turnRead: TurnRead = { bluff: read.bluff, strategy: read.strategy, move: move.move, called };
  return { move, read: turnRead, runId: run.runId, ms: run.ms, usage: run.usage, removed: run.output.removed };
}
