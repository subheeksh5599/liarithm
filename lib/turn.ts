// One turn of questioning: brain decides, referee checks the move, voice speaks, referee checks the line.

import { decideMove, hasVoice, phraseWithBrain, speakLine } from "./models";
import { checkLine, checkMove } from "./referee";
import type { CaseFile, Claim, LogEntry, Move, TurnRead } from "./types";
import { graphId, type ReadOut } from "./graphs/client";
import { CALL_BLUFF, bluffCalled, decideWithGraph, readDetective } from "./graphs/steps";
import { clampStrategy, LEVELS, type Level } from "./levels";
import { suspectMemory } from "./memory";
import type { Habits } from "./profile";

export class TurnRefused extends Error {}

export interface TurnResult {
  line: string;
  claims: Claim[];
  move: Move;
  guarded: boolean;
  brain: string;
  voice: string;
  /** How the suspect read the detective, when the graphs ran. */
  read: TurnRead | null;
  /** SERV console run ids of this turn's graph runs. */
  runs: string[];
  /** Why the graph path was skipped or abandoned this turn, if it was. */
  graphNote: string | null;
  /** Claims the brain proposed that the referee dropped because they were not allowed. */
  droppedClaims: string[];
  /** Spoken lines the referee threw away before one passed. */
  rejectedLines: { line: string; leaks: string[] }[];
  usage: { brain: unknown; voice: unknown[] };
  ms: { brain: number; voice: number; total: number };
}

/**
 * Runs one turn. `shown` is every evidence id this suspect has seen, including any shown now.
 * The returned line has passed the referee; nothing else is ever returned.
 */
export async function runTurn(
  c: CaseFile,
  suspectId: string,
  question: string,
  evidence: string | null,
  shown: string[],
  log: LogEntry[],
  opts: { level?: Level; habits?: Habits | null } = {},
): Promise<TurnResult> {
  const t0 = Date.now();
  const ev = evidence ? c.evidence.find((e) => e.id === evidence) ?? null : null;
  const asked = ev ? `${question}\n[The detective shows you: ${ev.title}. ${ev.lines.join(". ")}]` : question;

  const level = opts.level ?? 1;
  const brain = await decide(c, suspectId, question, asked, evidence, shown, log, level, opts.habits ?? null);
  const tBrain = Date.now();
  const moveCheck = checkMove(c, suspectId, brain.move, shown);
  if (!moveCheck.ok) {
    // A move outside the rules is never voiced. Keep only the claims that pass on their own.
    brain.move.claims = brain.move.claims.filter((cl) => checkMove(c, suspectId, { ...brain.move, claims: [cl] }, shown).ok);
  }

  const rejectedLines: TurnResult["rejectedLines"] = [];
  const voiceUsage: unknown[] = [];
  let line = "";
  let voice = "";
  let claims: Claim[] = [];
  for (let k = 0; k < (hasVoice() ? 3 : 0); k++) {
    const note = rejectedLines.length ? rejectedLines[rejectedLines.length - 1].leaks.join("; ") : null;
    const spoken = await speakLine(c, suspectId, asked, brain.move, log, note);
    voiceUsage.push(spoken.usage);
    const lc = checkLine(c, suspectId, spoken.line, brain.move, shown);
    if (lc.ok && spoken.line) {
      line = spoken.line;
      voice = spoken.voice;
      claims = lc.claims;
      break;
    }
    rejectedLines.push({ line: spoken.line, leaks: lc.leaks.length ? lc.leaks : ["empty line"] });
  }
  if (!line) {
    const phrased = await phraseWithBrain(c, suspectId, asked, brain.move);
    const lc = checkLine(c, suspectId, phrased, brain.move, shown);
    if (!lc.ok || !phrased) throw new TurnRefused("They hesitate. Ask again.");
    line = phrased;
    voice = brain.brain;
    claims = lc.claims;
  }
  const tEnd = Date.now();
  return {
    line,
    claims,
    move: brain.move,
    guarded: brain.guarded,
    brain: brain.brain,
    voice,
    read: brain.read,
    runs: brain.runs,
    graphNote: brain.graphNote,
    droppedClaims: moveCheck.ok ? [] : moveCheck.errors,
    rejectedLines,
    usage: { brain: brain.usage, voice: voiceUsage },
    ms: { brain: tBrain - t0, voice: tEnd - tBrain, total: tEnd - t0 },
  };
}

/**
 * Graph Sharding path. Graph 1 reads the detective on every question. Graph 2 decides the move when it can run;
 * otherwise the single SERV call decides it, with graph 1's read in its input. A graph that is missing or
 * refused never stops the game: without graph 1 the turn is exactly the single SERV call.
 */
async function decide(c: CaseFile, suspectId: string, question: string, asked: string, evidence: string | null, shown: string[], log: LogEntry[], level: Level, habits: Habits | null) {
  const runs: string[] = [];
  const notes: string[] = [];
  let read: Awaited<ReturnType<typeof readDetective>>["read"] | null = null;
  if (graphId("read")) {
    try {
      const r = await readDetective(c, suspectId, question, evidence, shown, log, level, habits);
      read = r.read;
      if (r.runId) runs.push(r.runId);
    } catch (e) {
      notes.push(`read graph: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (graphId("move")) {
    try {
      const m = await decideWithGraph(c, suspectId, asked, read ?? { bluff: "no_claim", strategy: "hold_story" }, shown, log, level);
      if (m.runId) runs.push(m.runId);
      return { move: m.move, guarded: false, usage: m.usage, brain: "SERV graph", read: m.read, runs, graphNote: notes.join("; ") || null };
    } catch (e) {
      notes.push(`move graph: ${e instanceof Error ? e.message : e}`);
    }
  }
  // Without graph 1, the same single call reads the detective itself from the same memory, habits and level.
  const context = read ? null : selfReadContext(c, suspectId, log, level, habits);
  const single = await decideMove(c, suspectId, asked, shown, evidence, log, { read: read ? { bluff: read.bluff, strategy: read.strategy } : null, context });
  const byGraph = !!read;
  if (!read && single.selfRead) read = { bluff: single.selfRead.bluff as ReadOut["bluff"], strategy: clampStrategy(level, single.selfRead.strategy as ReadOut["strategy"]), claims: [] };
  let turnRead: TurnRead | null = null;
  if (read) {
    const called = bluffCalled(level, read, evidence) && single.move.move !== "refuse";
    if (called) single.move.intent = `${single.move.intent} ${CALL_BLUFF}`.trim();
    turnRead = { bluff: read.bluff, strategy: read.strategy, move: single.move.move, called };
  }
  return { ...single, brain: byGraph ? `${single.brain} + graph` : single.brain, read: turnRead, runs, graphNote: notes.join("; ") || null };
}

/** What the single brain call sees to read the detective when graph 1 did not run: the same memory, habits and level. */
export function selfReadContext(c: CaseFile, suspectId: string, log: LogEntry[], level: Level, habits: Habits | null) {
  const m = suspectMemory(c, log, suspectId);
  return {
    heard_about_you: m.heard_about_me,
    pressed_without_new_evidence: m.pressure,
    detective_habits: habits,
    strategies_allowed: LEVELS[level].strategies,
  };
}
