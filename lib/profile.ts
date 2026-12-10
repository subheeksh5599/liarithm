// What suspects learn about a player across games. Carried by the browser as a signed token: the server
// signs it, so it cannot be edited to make games easier (clearing it starts over at level 1).

import { createHmac, timingSafeEqual } from "node:crypto";
import { levelFor, type Level } from "./levels";
import type { LogEntry } from "./types";

export interface Profile {
  v: 1;
  games: number;
  wins: number;
  bluffsTried: number;
  bluffsCaught: number;
  /** Sum and count of the turn on which the player first showed evidence, per game. */
  evidenceTurnSum: number;
  evidenceTurnCount: number;
  /** The player's last opening questions, newest last. */
  openers: string[];
  /** How often each suspect was the first one questioned. */
  firstAsked: Record<string, number>;
}

export const freshProfile = (): Profile => ({ v: 1, games: 0, wins: 0, bluffsTried: 0, bluffsCaught: 0, evidenceTurnSum: 0, evidenceTurnCount: 0, openers: [], firstAsked: {} });

function key(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET is not set (32+ characters required).");
  return s;
}

const mac = (body: string) => createHmac("sha256", key()).update(`profile|${body}`).digest("base64url");

export function signProfile(p: Profile): string {
  const body = Buffer.from(JSON.stringify(p)).toString("base64url");
  return `${body}.${mac(body)}`;
}

/** A missing, edited or unreadable token gives a fresh profile, never an error. */
export function openProfile(token: unknown): Profile {
  if (typeof token !== "string" || token.length > 8000) return freshProfile();
  const [body, sig] = token.split(".");
  if (!body || !sig) return freshProfile();
  const want = Buffer.from(mac(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return freshProfile();
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Profile;
    return p?.v === 1 ? { ...freshProfile(), ...p } : freshProfile();
  } catch {
    return freshProfile();
  }
}

export const profileLevel = (p: Profile): Level => levelFor(p.wins);

/** What graph 1 sees about the player's habits. */
export function habits(p: Profile) {
  const first = Object.entries(p.firstAsked).sort((a, b) => b[1] - a[1])[0];
  return {
    games: p.games,
    bluffs_tried: p.bluffsTried,
    bluffs_caught: p.bluffsCaught,
    usual_evidence_turn: p.evidenceTurnCount ? Math.round(p.evidenceTurnSum / p.evidenceTurnCount) : null,
    openers: p.openers.slice(-3),
    usually_questions_first: first ? first[0] : null,
  };
}
export type Habits = ReturnType<typeof habits>;

/** Folds one finished game into the profile. Only the signed, verified log is read. */
export function learnFromGame(p: Profile, log: LogEntry[], won: boolean): Profile {
  const next: Profile = { ...p, openers: [...p.openers], firstAsked: { ...p.firstAsked } };
  next.games += 1;
  if (won) next.wins += 1;
  for (const e of log) {
    if (e.read?.bluff === "bluff") {
      next.bluffsTried += 1;
      if (e.read.called) next.bluffsCaught += 1;
    }
  }
  const firstEvidence = log.findIndex((e) => e.evidence);
  if (firstEvidence >= 0) {
    next.evidenceTurnSum += firstEvidence + 1;
    next.evidenceTurnCount += 1;
  }
  if (log[0]) {
    next.openers = [...next.openers, log[0].question.slice(0, 120)].slice(-5);
    next.firstAsked[log[0].suspectId] = (next.firstAsked[log[0].suspectId] ?? 0) + 1;
  }
  return next;
}
