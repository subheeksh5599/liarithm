import { NextResponse } from "next/server";
import { fail, openSession, shownAll } from "@/lib/api";
import { graphId } from "@/lib/graphs/client";
import { codeReview, reviewCase } from "@/lib/graphs/review";

export const maxDuration = 300;

/**
 * After the accusation: graph 3 explains, turn by turn, why each suspect said what they said.
 * Only the turning points come back, and every sentence is checked against the signed log.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const { c, log } = openSession(body.token, body.log);
    if (log.length === 0) return NextResponse.json({ turns: [] });
    // Graph 3 writes the review when it can run; otherwise code writes it from the same signed log.
    let review = codeReview(c, log, shownAll(log));
    if (graphId("review")) {
      try {
        review = (await reviewCase(c, log, shownAll(log))).review;
      } catch {}
    }
    const points = review.turns.filter((t) => t.turning_point).slice(0, 5);
    return NextResponse.json({ turns: points.length ? points : review.turns.slice(-3) });
  } catch (e) {
    return fail(e);
  }
}
