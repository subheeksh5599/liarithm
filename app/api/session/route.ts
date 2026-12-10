import { NextResponse } from "next/server";
import { drawCase, publicCase } from "@/lib/cases";
import { fail, HttpError } from "@/lib/api";
import { newSession } from "@/lib/session";
import { habits, openProfile, profileLevel } from "@/lib/profile";
import { LEVELS, withLevel } from "@/lib/levels";

export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const { caseId, profile: token } = (await req.json().catch(() => ({}))) as { caseId?: string; profile?: unknown };
    const drawn = drawCase(String(caseId ?? ""));
    if (!drawn) throw new HttpError(404, "Case not found.");
    const profile = openProfile(token);
    const level = profileLevel(profile);
    const { c, variant } = drawn;
    const { token: sessionToken, commit, session } = newSession(c, variant, level, profile.games ? habits(profile) : null);
    return NextResponse.json({ token: sessionToken, commit, startedAt: session.startedAt, case: publicCase(withLevel(c, level)), level: { level, name: LEVELS[level].name, turns: LEVELS[level].turns } });
  } catch (e) {
    return fail(e);
  }
}
