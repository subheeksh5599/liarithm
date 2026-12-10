// Calls a SERV Graph Sharding graph. A graph is called like a model: its gr_ id goes where the
// model name goes, the run input goes in `instructions`, and the answer follows the graph's output schema.

import { UpstreamError } from "../models";

export type GraphName = "read" | "move" | "review" | "check";

const ENV: Record<GraphName, string> = {
  read: "SERV_GRAPH_READ_ID",
  move: "SERV_GRAPH_MOVE_ID",
  review: "SERV_GRAPH_REVIEW_ID",
  check: "SERV_GRAPH_CHECK_ID",
};

/** The graph id for a step, or null when it is not configured (the game then uses the single SERV call). */
export function graphId(name: GraphName): string | null {
  const id = process.env[ENV[name]];
  return id && /^gr_[a-z0-9]+$/i.test(id) && process.env.SERV_API_KEY ? id : null;
}

export interface GraphRun<T> {
  output: T;
  /** The run id from x-openserv-request-id; the run's steps are recorded under it in the SERV console. */
  runId: string | null;
  graph: string;
  ms: number;
  usage: unknown;
}

/** The text of a /v1/responses answer: `output_text` when present, otherwise the message parts. */
export function responseText(data: unknown): string {
  const d = data as { output_text?: unknown; output?: { type?: string; content?: { type?: string; text?: string }[] }[] };
  if (typeof d?.output_text === "string") return d.output_text;
  const parts: string[] = [];
  for (const item of d?.output ?? []) {
    if (item?.type !== "message") continue;
    for (const c of item.content ?? []) if (typeof c?.text === "string") parts.push(c.text);
  }
  return parts.join("");
}

/** Parses the graph's JSON answer, tolerating a fenced code block around it. */
export function parseGraphJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(t);
}

/**
 * Output cap per graph. SERV reserves a run's worst-case cost before it starts, so an uncapped graph with an
 * agent step can be refused on a small balance; the cap keeps that reservation near what a run really costs.
 */
// A graph refused for credit (402) is skipped for 10 minutes instead of costing every turn a round trip.
const skipUntil = new Map<GraphName, number>();
export const graphSkipped = (name: GraphName) => (skipUntil.get(name) ?? 0) > Date.now();
/** Tests only: forget every skip. */
export const resetGraphSkips = () => skipUntil.clear();

export const MAX_OUTPUT: Record<GraphName, number> = { read: 1500, move: 1500, review: 3000, check: 3000 };

export async function runGraph<T>(name: GraphName, input: unknown, validate: (v: unknown) => T, timeoutMs = 120_000): Promise<GraphRun<T>> {
  const id = graphId(name);
  if (!id) throw new UpstreamError(`graph:${name}`, 404, `Graph ${name} is not configured.`);
  if (graphSkipped(name)) throw new UpstreamError(`graph:${name}`, 402, `Graph ${name} was refused for credit recently; skipping it.`);
  const base = (process.env.SERV_BASE_URL ?? "https://inference-api.openserv.ai/v1").replace(/\/$/, "");
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(`${base}/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.SERV_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: id, instructions: JSON.stringify(input), max_output_tokens: MAX_OUTPUT[name] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new UpstreamError(`graph:${name}`, timedOut ? 504 : 503, `Graph ${name} ${timedOut ? "timed out" : "could not be reached"}`);
  }
  const body = await res.text();
  if (res.status === 402) skipUntil.set(name, Date.now() + 600_000);
  if (!res.ok) throw new UpstreamError(`graph:${name}`, res.status, `Graph ${name} returned ${res.status}: ${body.slice(0, 300)}`);
  let data: { status?: string; usage?: unknown };
  try {
    data = JSON.parse(body);
  } catch {
    throw new UpstreamError(`graph:${name}`, 502, `Graph ${name} returned something that is not JSON.`);
  }
  if (data.status && data.status !== "completed") throw new UpstreamError(`graph:${name}`, 502, `Graph ${name} run ended as ${data.status}.`);
  let output: T;
  try {
    output = validate(parseGraphJson(responseText(data)));
  } catch (e) {
    throw new UpstreamError(`graph:${name}`, 502, `Graph ${name} answered outside its schema: ${e instanceof Error ? e.message : e}`);
  }
  return { output, runId: res.headers.get("x-openserv-request-id"), graph: id, ms: Date.now() - t0, usage: data.usage ?? null };
}

// ---------------------------------------------------------------- validators (the game never trusts a graph's shape)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, list: readonly T[], field: string): T => {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new Error(`${field} must be one of ${list.join(", ")}`);
  return v as T;
};
const str = (v: unknown, field: string, max = 400): string => {
  if (typeof v !== "string") throw new Error(`${field} must be a string`);
  return v.slice(0, max);
};

export const BLUFF = ["backed", "bluff", "no_claim"] as const;
export const STRATEGY = ["hold_story", "shift_blame", "small_truth", "go_silent", "play_along"] as const;
export const MOVES = ["deny", "deflect", "partial_admit", "admit", "refuse", "answer"] as const;
export const TURNING = ["unlock", "lie", "bluff_caught", "gave_ground"] as const;

export interface ReadOut {
  bluff: (typeof BLUFF)[number];
  strategy: (typeof STRATEGY)[number];
  claims: { text: string; backed: boolean }[];
}

export function validateRead(v: unknown): ReadOut {
  if (!isObj(v)) throw new Error("not an object");
  const claims = Array.isArray(v.claims) ? v.claims.filter(isObj).map((c) => ({ text: str(c.text, "claims.text", 200), backed: c.backed === true })) : [];
  return { bluff: oneOf(v.bluff, BLUFF, "bluff"), strategy: oneOf(v.strategy, STRATEGY, "strategy"), claims: claims.slice(0, 8) };
}

export interface MoveOut {
  move: (typeof MOVES)[number];
  claims: { slot: string; value: string }[];
  tone: string;
  intent: string;
  removed: string[];
}

export function validateMove(v: unknown): MoveOut {
  if (!isObj(v)) throw new Error("not an object");
  if (!Array.isArray(v.claims)) throw new Error("claims must be an array");
  return {
    move: oneOf(v.move, MOVES, "move"),
    claims: v.claims.filter(isObj).map((c) => ({ slot: str(c.slot, "claims.slot", 80), value: str(c.value, "claims.value", 80) })).slice(0, 6),
    tone: str(v.tone ?? "", "tone", 60),
    intent: str(v.intent ?? "", "intent", 400),
    removed: Array.isArray(v.removed) ? v.removed.filter((x): x is string => typeof x === "string").slice(0, 10) : [],
  };
}

export interface ReviewOut {
  turns: { turn: number; why: string; turning_point: (typeof TURNING)[number] | null }[];
  dropped: number;
}

export function validateReview(v: unknown): ReviewOut {
  if (!isObj(v) || !Array.isArray(v.turns)) throw new Error("turns must be an array");
  return {
    turns: v.turns.filter(isObj).map((t) => ({
      turn: Number(t.turn),
      why: str(t.why, "why", 300),
      turning_point: t.turning_point == null ? null : oneOf(t.turning_point, TURNING, "turning_point"),
    })),
    dropped: Number(v.dropped) || 0,
  };
}

export interface CheckOut {
  fixes: { issue: string; fix: string; patch: string }[];
}

export function validateCheck(v: unknown): CheckOut {
  if (!isObj(v)) throw new Error("not an object");
  const fixes = Array.isArray(v.fixes) ? v.fixes.filter(isObj) : [];
  return {
    fixes: fixes.map((f) => ({ issue: str(f.issue ?? "", "issue", 200), fix: str(f.fix ?? "", "fix", 400), patch: typeof f.patch === "string" ? f.patch.slice(0, 4000) : JSON.stringify(f.patch ?? null) })).slice(0, 12),
  };
}
