// The game's graph steps. Each builds a graph's input from the signed log, runs the graph, and hands the
// answer back to plain code. A graph's answer is advice: the referee checks it again before anything is shown.

import { allowedValues } from "../referee";
import { evidenceSeen, suspectMemory } from "../memory";
import { clampStrategy, LEVELS, type Level } from "../levels";
import type { Habits } from "../profile";
import type { CaseFile, LogEntry, Move, TurnRead } from "../types";
import { runGraph, validateMove, validateRead, type ReadOut } from "./client";

export function readInput(c: CaseFile, suspectId: string, question: string, evidence: string | null, shown: string[], log: LogEntry[], level: Level, habits: Habits | null) {
  const s = c.suspects.find((x) => x.id === suspectId)!;
  return {
    suspect: { id: s.id, name: s.name },
    question,
    evidence_shown_now: evidence,
    evidence_seen: evidenceSeen(c, shown),
    memory: suspectMemory(c, log, suspectId),
    unlocked: allowedValues(c, suspectId, shown),
    profile: habits ?? { games: 0, bluffs_tried: 0, bluffs_caught: 0, usual_evidence_turn: null, openers: [], usually_questions_first: null },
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
    read: { bluff: read.bluff, strategy: read.strategy },
    rules: s.rules.map((r) => ({ slot: r.slot, cover: r.cover, truth: r.truth, admit_after: r.admitAfter })),
    unlocked: allowedValues(c, suspectId, shown),
    forbidden: s.forbidden,
    last_claims: Array.from(last, ([slot, value]) => ({ slot, value })),
  };
}

/** The line a suspect is told to deliver when they call the detective's bluff. */
export const CALL_BLUFF = "The detective is claiming something they have not shown you. Call the bluff: tell them to put it on the table or stop guessing.";

export function bluffCalled(level: Level, read: Pick<ReadOut, "bluff" | "strategy">): boolean {
  return LEVELS[level].callsBluffs && read.bluff === "bluff" && read.strategy !== "play_along";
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
