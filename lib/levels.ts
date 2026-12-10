// Difficulty levels. A level only changes settings the referee already enforces, so it can never make a case
// unwinnable: every version of every case is run through the case checker at every level in tests/graphs.test.ts.

import type { CaseFile } from "./types";

export type Level = 1 | 2 | 3 | 4;

export interface LevelRules {
  level: Level;
  /** Questions the detective gets. */
  turns: number;
  /** Suspects call a claim the detective has not backed with evidence. */
  callsBluffs: boolean;
  /** Strategies the suspect may pick at this level; anything else is clamped to hold_story. */
  strategies: readonly ("hold_story" | "shift_blame" | "small_truth" | "go_silent" | "play_along")[];
  /** Wins needed to reach this level. */
  unlockAt: number;
  name: string;
}

export const LEVELS: Record<Level, LevelRules> = {
  1: { level: 1, turns: 24, callsBluffs: false, strategies: ["hold_story", "small_truth", "go_silent"], unlockAt: 0, name: "Rookie" },
  2: { level: 2, turns: 24, callsBluffs: true, strategies: ["hold_story", "shift_blame", "small_truth", "go_silent", "play_along"], unlockAt: 1, name: "Detective" },
  3: { level: 3, turns: 20, callsBluffs: true, strategies: ["hold_story", "shift_blame", "small_truth", "go_silent", "play_along"], unlockAt: 3, name: "Inspector" },
  4: { level: 4, turns: 16, callsBluffs: true, strategies: ["hold_story", "shift_blame", "small_truth", "go_silent", "play_along"], unlockAt: 5, name: "Chief" },
};

export function levelFor(wins: number): Level {
  let lv: Level = 1;
  for (const l of [1, 2, 3, 4] as Level[]) if (wins >= LEVELS[l].unlockAt) lv = l;
  return lv;
}

export function asLevel(v: unknown): Level {
  return v === 2 || v === 3 || v === 4 ? v : 1;
}

/** The case as played at a level: the same story and evidence, fewer questions at higher levels. */
export function withLevel(c: CaseFile, level: Level): CaseFile {
  return { ...c, turnLimit: Math.min(c.turnLimit, LEVELS[level].turns) };
}

/** A strategy outside the level's list falls back to holding the story. */
export function clampStrategy<S extends string>(level: Level, strategy: S): S | "hold_story" {
  return (LEVELS[level].strategies as readonly string[]).includes(strategy) ? strategy : "hold_story";
}
