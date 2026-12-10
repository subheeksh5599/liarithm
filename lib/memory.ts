// What a suspect remembers during one game. Built from the signed log on every question, so it can't be edited.

import type { CaseFile, LogEntry } from "./types";

export interface Memory {
  /** Everything this suspect has claimed so far. */
  own_claims: { turn: number; slot: string; value: string }[];
  /** Lines other suspects said about this suspect by name. */
  heard_about_me: { turn: number; from: string; said: string }[];
  /** How many times in a row the detective has pressed this suspect without showing new evidence. */
  pressure: number;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function suspectMemory(c: CaseFile, log: LogEntry[], suspectId: string): Memory {
  const me = c.suspects.find((s) => s.id === suspectId);
  if (!me) throw new Error(`Unknown suspect: ${suspectId}`);
  const first = me.name.split(/\s+/)[0];
  const named = new RegExp(`\\b(${escape(me.name)}|${escape(first)})\\b`, "i");
  const own_claims = log.filter((e) => e.suspectId === suspectId).flatMap((e) => e.claims.map((cl) => ({ turn: e.i + 1, slot: cl.slot, value: cl.value })));
  const heard_about_me = log
    .filter((e) => e.suspectId !== suspectId && named.test(e.line))
    .map((e) => ({ turn: e.i + 1, from: c.suspects.find((s) => s.id === e.suspectId)?.name ?? e.suspectId, said: e.line.slice(0, 300) }))
    .slice(-6);
  let pressure = 0;
  for (const e of log.filter((x) => x.suspectId === suspectId).reverse()) {
    if (e.evidence) break;
    pressure += 1;
  }
  return { own_claims, heard_about_me, pressure };
}

/** The evidence a suspect has been shown, with the facts each card fixes, in plain labels. */
export function evidenceSeen(c: CaseFile, shown: string[]) {
  return shown.map((id) => {
    const e = c.evidence.find((x) => x.id === id)!;
    return {
      id,
      title: e.title,
      facts: e.fixes.map((f) => ({ slot: f.slot, value: f.value, label: c.slots.find((s) => s.id === f.slot)?.values[f.value]?.label ?? f.value })),
    };
  });
}
