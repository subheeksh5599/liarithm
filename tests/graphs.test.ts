import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blackDiamondVariants } from "@/lib/cases/black-diamond";
import { sampleCase } from "@/lib/cases/sample";
import { checkCase } from "@/lib/checker";
import { BLUFF, MOVES, STRATEGY, graphId, graphSkipped, resetGraphSkips, parseGraphJson, responseText, runGraph, validateCheck, validateMove, validateRead, validateReview } from "@/lib/graphs/client";
import { applyPatch, codeReview, plainWords, fromCheckShape, keepGrounded, reviewInput, toCheckShape, verifyFix } from "@/lib/graphs/review";
import { CALL_BLUFF, bluffCalled, decideWithGraph, moveInput, readDetective, readInput } from "@/lib/graphs/steps";
import { LEVELS, asLevel, clampStrategy, levelFor, withLevel, type Level } from "@/lib/levels";
import { evidenceSeen, suspectMemory } from "@/lib/memory";
import { freshProfile, habits, learnFromGame, openProfile, profileLevel, signProfile } from "@/lib/profile";
import { checkMove } from "@/lib/referee";
import { appendEntry, newSession, unseal, verifyLog } from "@/lib/session";
import type { LogEntry, TurnRead } from "@/lib/types";
import { UpstreamError, decideMove } from "@/lib/models";
import { selfReadContext } from "@/lib/turn";

const c = blackDiamondVariants[0];
const LEVEL_LIST: Level[] = [1, 2, 3, 4];

// Logs are built while the suites are collected, so the secret is set at import time.
process.env.SESSION_SECRET = "test-secret-only-for-the-test-suite-0123456789";

const clearGraphEnv = () => {
  for (const k of ["SERV_API_KEY", "SERV_GRAPH_READ_ID", "SERV_GRAPH_MOVE_ID", "SERV_GRAPH_REVIEW_ID", "SERV_GRAPH_CHECK_ID", "SERV_BASE_URL"]) delete process.env[k];
};
beforeEach(() => {
  clearGraphEnv();
  resetGraphSkips();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ["SERV_API_KEY", "SERV_GRAPH_READ_ID", "SERV_GRAPH_MOVE_ID", "SERV_GRAPH_REVIEW_ID", "SERV_GRAPH_CHECK_ID", "SERV_BASE_URL"]) delete process.env[k];
});

function entry(log: LogEntry[], suspectId: string, line: string, opts: { evidence?: string | null; claims?: { slot: string; value: string }[]; read?: TurnRead | null; question?: string } = {}) {
  return appendEntry("sid", log, {
    suspectId,
    question: opts.question ?? "Where were you?",
    evidence: opts.evidence ?? null,
    line,
    claims: opts.claims ?? [],
    guarded: false,
    brain: "SERV graph",
    voice: "Dolphin",
    read: opts.read ?? null,
    runs: [],
  });
}

function play(steps: [string, string, Parameters<typeof entry>[3]?][]): LogEntry[] {
  const log: LogEntry[] = [];
  for (const [s, line, o] of steps) log.push(entry(log, s, line, o));
  return log;
}

function stubGraph(answer: unknown, init: { status?: number; runId?: string; text?: string } = {}) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, req: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(req.body)) });
      const text = init.text ?? JSON.stringify({ status: "completed", output_text: JSON.stringify(answer), usage: { input_tokens: 10, output_tokens: 5 } });
      return new Response(text, { status: init.status ?? 200, headers: { "x-openserv-request-id": init.runId ?? "run_1" } });
    }),
  );
  return calls;
}

function configure() {
  process.env.SERV_API_KEY = "test";
  process.env.SERV_GRAPH_READ_ID = "gr_aaa";
  process.env.SERV_GRAPH_MOVE_ID = "gr_bbb";
  process.env.SERV_GRAPH_REVIEW_ID = "gr_ccc";
  process.env.SERV_GRAPH_CHECK_ID = "gr_ddd";
}

// ---------------------------------------------------------------- graph client

describe("graph ids", () => {
  it("are off until both the id and the SERV key are set", () => {
    expect(graphId("read")).toBeNull();
    process.env.SERV_GRAPH_READ_ID = "gr_aaa";
    expect(graphId("read")).toBeNull();
    process.env.SERV_API_KEY = "k";
    expect(graphId("read")).toBe("gr_aaa");
  });
  it.each(["", "gpt-6", "gr_", "gr_abc def", "gr_abc;rm"])("rejects a malformed id %j", (id) => {
    process.env.SERV_API_KEY = "k";
    process.env.SERV_GRAPH_MOVE_ID = id;
    expect(graphId("move")).toBeNull();
  });
});

describe("reading a graph's answer", () => {
  it("uses output_text when present", () => expect(responseText({ output_text: "x" })).toBe("x"));
  it("joins message parts otherwise", () => expect(responseText({ output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "a" }, { type: "output_text", text: "b" }] }] })).toBe("ab"));
  it("returns empty text for an empty answer", () => expect(responseText({})).toBe(""));
  it("parses fenced JSON", () => expect(parseGraphJson('```json\n{"a":1}\n```')).toEqual({ a: 1 }));
  it("parses bare JSON", () => expect(parseGraphJson(' {"a":2} ')).toEqual({ a: 2 }));
});

describe("calling a graph", () => {
  it("sends the gr_ id as the model and the input as instructions, and returns the run id", async () => {
    configure();
    const calls = stubGraph({ bluff: "bluff", strategy: "hold_story", claims: [] }, { runId: "run_42" });
    const r = await runGraph("read", { q: 1 }, validateRead);
    expect(calls[0].url).toBe("https://inference-api.openserv.ai/v1/responses");
    expect(calls[0].body).toEqual({ model: "gr_aaa", instructions: JSON.stringify({ q: 1 }), max_output_tokens: 1500 });
    expect(r.runId).toBe("run_42");
    expect(r.output.bluff).toBe("bluff");
  });
  it.each([400, 402, 404, 409, 429, 500, 502])("turns HTTP %i into an UpstreamError with that status", async (status) => {
    configure();
    stubGraph(null, { status, text: '{"error":{"message":"x"}}' });
    await expect(runGraph("read", {}, validateRead)).rejects.toMatchObject({ status });
  });
  it("after a credit refusal the graph is skipped without another call", async () => {
    configure();
    const calls = stubGraph(null, { status: 402, text: '{"error":{"message":"Insufficient credits"}}' });
    await expect(runGraph("move", {}, validateMove)).rejects.toMatchObject({ status: 402 });
    expect(graphSkipped("move")).toBe(true);
    await expect(runGraph("move", {}, validateMove)).rejects.toThrow(/skipping/);
    expect(calls).toHaveLength(1);
    expect(graphSkipped("read")).toBe(false);
  });
  it("rejects a run that did not complete", async () => {
    configure();
    stubGraph(null, { text: JSON.stringify({ status: "failed" }) });
    await expect(runGraph("read", {}, validateRead)).rejects.toBeInstanceOf(UpstreamError);
  });
  it("rejects an answer outside the schema", async () => {
    configure();
    stubGraph({ bluff: "maybe", strategy: "hold_story" });
    await expect(runGraph("read", {}, validateRead)).rejects.toThrow(/schema/);
  });
  it("rejects a body that is not JSON", async () => {
    configure();
    stubGraph(null, { text: "<html>" });
    await expect(runGraph("read", {}, validateRead)).rejects.toThrow(/not JSON/);
  });
  it("refuses to run an unconfigured graph", async () => {
    await expect(runGraph("move", {}, validateMove)).rejects.toMatchObject({ status: 404 });
  });
});

describe("validators accept every allowed value and nothing else", () => {
  for (const b of BLUFF) for (const s of STRATEGY) it(`read ${b} + ${s}`, () => expect(validateRead({ bluff: b, strategy: s, claims: [] })).toMatchObject({ bluff: b, strategy: s }));
  for (const m of MOVES) it(`move ${m}`, () => expect(validateMove({ move: m, claims: [], tone: "t", intent: "i" }).move).toBe(m));
  it.each(["confess", "", null, 3, "DENY"])("rejects move %j", (m) => expect(() => validateMove({ move: m, claims: [] })).toThrow());
  it.each(["lying", "", null, "BLUFF"])("rejects bluff %j", (b) => expect(() => validateRead({ bluff: b, strategy: "hold_story" })).toThrow());
  it("caps claims and string lengths", () => {
    const m = validateMove({ move: "deny", claims: Array.from({ length: 20 }, () => ({ slot: "s", value: "v" })), tone: "x".repeat(500), intent: "y".repeat(900) });
    expect(m.claims).toHaveLength(6);
    expect(m.tone.length).toBe(60);
    expect(m.intent.length).toBe(400);
  });
  it("requires claims to be an array", () => expect(() => validateMove({ move: "deny", claims: "kai" })).toThrow());
  it("reads a review with null turning points", () => expect(validateReview({ turns: [{ turn: 1, why: "x", turning_point: null }], dropped: 0 }).turns[0].turning_point).toBeNull());
  it("rejects an unknown turning point", () => expect(() => validateReview({ turns: [{ turn: 1, why: "x", turning_point: "win" }] })).toThrow());
  it("stringifies an object patch", () => expect(validateCheck({ fixes: [{ issue: "a", fix: "b", patch: [{ op: "add" }] }] }).fixes[0].patch).toBe('[{"op":"add"}]'));
});

// ---------------------------------------------------------------- memory

describe("suspect memory", () => {
  const log = play([
    ["kai", "Maple Cafe, detective.", { claims: [{ slot: "kai.where", value: "maple_cafe" }] }],
    ["sora", "Kai left early, I think.", {}],
    ["kai", "Still the cafe.", { claims: [{ slot: "kai.where", value: "maple_cafe" }] }],
    ["jin", "I saw nobody.", {}],
  ]);
  const m = suspectMemory(c, log, "kai");
  it("keeps every claim the suspect made, with the turn", () => expect(m.own_claims).toEqual([{ turn: 1, slot: "kai.where", value: "maple_cafe" }, { turn: 3, slot: "kai.where", value: "maple_cafe" }]));
  it("hears what others said about them by name", () => expect(m.heard_about_me).toEqual([{ turn: 2, from: "Sora", said: "Kai left early, I think." }]));
  it("does not hear lines that don't name them", () => expect(suspectMemory(c, log, "ren").heard_about_me).toEqual([]));
  it("counts pressure without evidence", () => expect(m.pressure).toBe(2));
  it("resets pressure once evidence is shown", () => {
    const l2 = [...log];
    l2.push(entry(l2, "kai", "That proves nothing.", { evidence: "ev-phone" }));
    l2.push(entry(l2, "kai", "Again?"));
    expect(suspectMemory(c, l2, "kai").pressure).toBe(1);
  });
  it("labels the facts on evidence seen", () => expect(evidenceSeen(c, ["ev-phone"])[0].facts).toEqual([{ slot: "kai.where", value: "dockyard", label: c.slots.find((s) => s.id === "kai.where")!.values.dockyard.label }]));
  for (const v of blackDiamondVariants) for (const s of v.suspects) it(`builds for ${s.id} in the ${v.truth.culprit} version`, () => expect(suspectMemory(v, [], s.id)).toEqual({ own_claims: [], heard_about_me: [], pressure: 0 }));
  it("throws on an unknown suspect", () => expect(() => suspectMemory(c, [], "nobody")).toThrow());
});

// ---------------------------------------------------------------- levels

describe("levels", () => {
  it.each([
    [0, 1],
    [1, 2],
    [2, 2],
    [3, 3],
    [4, 3],
    [5, 4],
    [50, 4],
  ])("%i wins is level %i", (w, l) => expect(levelFor(w)).toBe(l));
  it.each([[2, 2], [4, 4], [0, 1], [9, 1], ["3", 1], [null, 1]])("asLevel(%j) = %i", (v, l) => expect(asLevel(v)).toBe(l));
  for (const lv of LEVEL_LIST)
    for (const [k, v] of blackDiamondVariants.entries())
      it(`version ${k + 1} passes the case checker at level ${lv}`, () => {
        const played = withLevel(v, lv);
        expect(played.turnLimit).toBe(Math.min(v.turnLimit, LEVELS[lv].turns));
        const r = checkCase(played);
        expect(r.issues).toEqual([]);
        expect(r.provableLies.some((p) => p.suspectId === v.truth.culprit)).toBe(true);
      });
  it("never changes the story, only the question count", () => {
    const p = withLevel(c, 4);
    expect(p.truth).toBe(c.truth);
    expect(p.suspects).toBe(c.suspects);
    expect(p.evidence).toBe(c.evidence);
  });
  it("turns only go down as levels go up", () => expect([1, 2, 3, 4].map((l) => LEVELS[l as Level].turns)).toEqual([24, 24, 20, 16]));
  for (const lv of LEVEL_LIST) for (const s of STRATEGY) it(`level ${lv} clamps ${s}`, () => expect(clampStrategy(lv, s)).toBe((LEVELS[lv].strategies as readonly string[]).includes(s) ? s : "hold_story"));
});

// ---------------------------------------------------------------- profile

describe("player profile", () => {
  it("round-trips through a signed token", () => {
    const p = { ...freshProfile(), wins: 3, games: 4 };
    expect(openProfile(signProfile(p))).toEqual(p);
  });
  it.each([undefined, null, 5, "", "abc", "abc.def", "x".repeat(9000)])("gives a fresh profile for %j", (t) => expect(openProfile(t)).toEqual(freshProfile()));
  it("gives a fresh profile when the body is edited", () => {
    const t = signProfile({ ...freshProfile(), wins: 0 });
    const [, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ ...freshProfile(), wins: 0, games: 99 })).toString("base64url");
    expect(openProfile(`${forged}.${sig}`)).toEqual(freshProfile());
  });
  it("gives a fresh profile when signed with another secret", () => {
    const t = signProfile({ ...freshProfile(), wins: 9 });
    process.env.SESSION_SECRET = "another-secret-for-this-one-test-only-000000";
    try {
      expect(openProfile(t).wins).toBe(0);
    } finally {
      process.env.SESSION_SECRET = "test-secret-only-for-the-test-suite-0123456789";
    }
  });
  const read = (bluff: TurnRead["bluff"], called: boolean): TurnRead => ({ bluff, strategy: "hold_story", move: "deny", called });
  const game = play([
    ["kai", "Cafe.", { question: "Where were you at eight?" }],
    ["kai", "Prove it.", { read: read("bluff", true) }],
    ["sora", "Home.", { read: read("bluff", false) }],
    ["kai", "Fine.", { evidence: "ev-phone", read: read("backed", false) }],
  ]);
  const after = learnFromGame(freshProfile(), game, true);
  it("counts the game and the win", () => expect([after.games, after.wins]).toEqual([1, 1]));
  it("counts bluffs tried and caught", () => expect([after.bluffsTried, after.bluffsCaught]).toEqual([2, 1]));
  it("records when evidence was first shown", () => expect(habits(after).usual_evidence_turn).toBe(4));
  it("records the opener and who was questioned first", () => {
    expect(after.openers).toEqual(["Where were you at eight?"]);
    expect(habits(after).usually_questions_first).toBe("kai");
  });
  it("keeps only the last five openers", () => {
    let p = freshProfile();
    for (let k = 0; k < 8; k++) p = learnFromGame(p, play([["jin", "x", { question: `q${k}` }]]), false);
    expect(p.openers).toEqual(["q3", "q4", "q5", "q6", "q7"]);
    expect(p.wins).toBe(0);
  });
  it("a loss does not raise the level", () => expect(profileLevel(learnFromGame(freshProfile(), game, false))).toBe(1));
  it("one win reaches level 2", () => expect(profileLevel(after)).toBe(2));
  it("an empty game still counts as played", () => expect(learnFromGame(freshProfile(), [], false).games).toBe(1));
});

// ---------------------------------------------------------------- session carries the level and the read

describe("session and log", () => {
  it("seals the level and habits into the session", () => {
    const h = habits({ ...freshProfile(), games: 2 });
    const s = unseal(newSession(c, 0, 3, h).token);
    expect(s.level).toBe(3);
    expect(s.habits).toEqual(h);
  });
  it("a log with reads survives a JSON round trip and still verifies", () => {
    const log = play([["kai", "x", { read: { bluff: "bluff", strategy: "go_silent", move: "deflect", called: true } }], ["sora", "y"]]);
    expect(verifyLog("sid", JSON.parse(JSON.stringify(log)))).toEqual({ ok: true });
  });
  it("editing a read breaks the log", () => {
    const log = play([["kai", "x", { read: { bluff: "bluff", strategy: "go_silent", move: "deflect", called: true } }]]);
    const forged = JSON.parse(JSON.stringify(log));
    forged[0].read.called = false;
    expect(verifyLog("sid", forged).ok).toBe(false);
  });
});

// ---------------------------------------------------------------- graph inputs and the bluff call

describe("graph inputs", () => {
  it("graph 1 sees memory, evidence seen, what is unlocked, habits and level", () => {
    const i = readInput(c, "kai", "Jin saw you", null, ["ev-phone"], [], 2, null);
    expect(Object.keys(i).sort()).toEqual(["evidence_seen", "evidence_shown_now", "level", "memory", "profile", "question", "suspect", "unlocked"]);
    expect(i.unlocked.find((u) => u.slot === "kai.where")?.values).toEqual(["maple_cafe", "dockyard"]);
    expect(i.evidence_seen[0].title).toContain("Near Dockyard");
    expect(i.profile).toEqual({ bluffs_tried: 0, bluffs_caught: 0, usual_evidence_turn: 0, openers: [] });
  });
  it("graph 1 never sees the truth or the secret", () => {
    const text = JSON.stringify(readInput(c, "kai", "q", null, [], [], 1, null));
    expect(text).not.toContain("truth");
    expect(text).not.toContain(c.suspects[0].secret.slice(0, 30));
  });
  for (const v of blackDiamondVariants)
    for (const s of v.suspects)
      it(`graph 2 for ${s.id} (${v.truth.culprit} version) offers only unlocked values`, () => {
        const i = moveInput(v, s.id, "q", { bluff: "no_claim", strategy: "hold_story" }, [], []);
        for (const r of s.rules) expect(i.unlocked.find((u) => u.slot === r.slot)?.values).toEqual([r.cover]);
        expect(i.read.bluff).toBe(false);
      });
  it("graph 2 carries the suspect's last claim per slot", () => {
    const log = play([["kai", "x", { claims: [{ slot: "kai.where", value: "maple_cafe" }] }]]);
    expect(moveInput(c, "kai", "q", { bluff: "no_claim", strategy: "hold_story" }, [], log).last_claims).toEqual([{ slot: "kai.where", value: "maple_cafe" }]);
  });
  for (const lv of LEVEL_LIST)
    for (const b of BLUFF)
      for (const s of STRATEGY)
        it(`level ${lv}, ${b}, ${s}: bluff called = ${LEVELS[lv].callsBluffs && b === "bluff" && s !== "play_along"}`, () => {
          expect(bluffCalled(lv, { bluff: b, strategy: s })).toBe(LEVELS[lv].callsBluffs && b === "bluff" && s !== "play_along");
          expect(bluffCalled(lv, { bluff: b, strategy: s }, "ev-phone")).toBe(false);
        });
});

describe("running graphs 1 and 2", () => {
  it("graph 1's strategy is clamped to the level", async () => {
    configure();
    stubGraph({ bluff: "bluff", strategy: "shift_blame", claims: [] });
    expect((await readDetective(c, "kai", "q", null, [], [], 1, null)).read.strategy).toBe("hold_story");
  });
  it("graph 2 adds the bluff call to the intent at level 2", async () => {
    configure();
    stubGraph({ move: "deny", claims: [], tone: "cool", intent: "Stay calm.", removed: [] });
    const r = await decideWithGraph(c, "kai", "q", { bluff: "bluff", strategy: "hold_story" }, [], [], 2);
    expect(r.move.intent).toBe(`Stay calm. ${CALL_BLUFF}`);
    expect(r.read).toEqual({ bluff: "bluff", strategy: "hold_story", move: "deny", called: true });
  });
  it("a locked value from graph 2 is still caught by the referee", async () => {
    configure();
    stubGraph({ move: "admit", claims: [{ slot: "kai.where", value: "dockyard" }], tone: "x", intent: "y", removed: [] });
    const r = await decideWithGraph(c, "kai", "q", { bluff: "no_claim", strategy: "small_truth" }, [], [], 1);
    expect(checkMove(c, "kai", r.move, []).ok).toBe(false);
  });
});

describe("reading the detective without graph 1", () => {
  const stubBrain = (move: Record<string, unknown>) => {
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, req: RequestInit) => {
        calls.push(JSON.parse(String(req.body)));
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(move) } }], usage: {} }), { status: 200 });
      }),
    );
    return calls;
  };
  const brainEnv = () => {
    process.env.SERV_API_KEY = "test";
    process.env.SERV_BASE_URL = "https://serv.test/v1";
    process.env.SERV_MODEL = "serv-test";
  };
  it("the single SERV call returns its own bluff read, kept apart from the move", async () => {
    brainEnv();
    const calls = stubBrain({ move: "deny", claims: [], tone: "cool", intent: "Stay calm.", bluff: "bluff", strategy: "hold_story" });
    const ctx = selfReadContext(c, "kai", [], 2, null);
    const r = await decideMove(c, "kai", "Jin saw you at the docks.", [], null, [], { context: ctx });
    expect(r.selfRead).toEqual({ bluff: "bluff", strategy: "hold_story" });
    expect(r.move).toEqual({ move: "deny", claims: [], tone: "cool", intent: "Stay calm." });
    const state = JSON.parse(String((calls[0].messages as { content: string }[])[1].content));
    expect(state.detective_context.strategies_allowed).toEqual(LEVELS[2].strategies);
    expect(state.detective_read).toBeUndefined();
  });
  it("the schema asks for the read on every call, so the cached prompt never changes", async () => {
    brainEnv();
    const calls = stubBrain({ move: "answer", claims: [], tone: "x", intent: "y", bluff: "no_claim", strategy: "hold_story" });
    await decideMove(c, "kai", "Hello.", [], null, []);
    const schema = (calls[0].response_format as { json_schema: { schema: { required: string[] } } }).json_schema.schema;
    expect(schema.required).toEqual(expect.arrayContaining(["bluff", "strategy"]));
  });
  it("a read outside the fixed lists is ignored", async () => {
    brainEnv();
    stubBrain({ move: "deny", claims: [], tone: "x", intent: "y", bluff: "maybe", strategy: "hold_story" });
    expect((await decideMove(c, "kai", "q", [], null, [])).selfRead).toBeNull();
  });
  it("an answer with no read still gives a move", async () => {
    brainEnv();
    stubBrain({ move: "deny", claims: [], tone: "x", intent: "y" });
    const r = await decideMove(c, "kai", "q", [], null, []);
    expect(r.selfRead).toBeNull();
    expect(r.move.move).toBe("deny");
  });
  it("the context carries what other suspects said, the pressure, habits and the level's strategies", () => {
    const l = play([["jin", "Kai was at the docks, I saw him."], ["kai", "No."], ["kai", "No."]]);
    const ctx = selfReadContext(c, "kai", l, 1, null);
    expect(ctx.heard_about_you.map((h) => h.from)).toEqual(["Jin"]);
    expect(ctx.strategies_allowed).toEqual(LEVELS[1].strategies);
    expect(ctx.pressed_without_new_evidence).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- graph 3: case review

describe("case review", () => {
  it("ids a graph echoes become the player's words", () => {
    const out = plainWords(c, 'Kai used hold_story to keep his kai.where "kai.where" alibi after ev-phone "ev-phone" [2].');
    expect(out).not.toMatch(/kai\.where|ev-phone|hold_story/);
    expect(out).toContain("the cover story");
    expect(out).toContain("[2]");
  });
  it("code writes a grounded review when graph 3 can't run", () => {
    const l = play([
      ["kai", "Cafe.", { claims: [{ slot: "kai.where", value: "maple_cafe" }] }],
      ["sora", "Prove it.", { read: { bluff: "bluff", strategy: "hold_story", move: "deny", called: true } }],
      ["kai", "Fine, the docks.", { evidence: "ev-phone", claims: [{ slot: "kai.where", value: "dockyard" }] }],
    ]);
    const r = codeReview(c, l, ["ev-phone"]);
    expect(r.turns.map((t) => t.turning_point)).toEqual(["lie", "bluff_caught", "gave_ground"]);
    expect(keepGrounded(r, l).turns).toHaveLength(3);
    expect(r.turns[0].why).toMatch(/^Kai lied about/);
  });
  it("code review of a quiet game is empty", () => expect(codeReview(c, play([["jin", "Nothing."]]), []).turns).toEqual([]));
  it("code review keeps at most five turning points", () => {
    const l: LogEntry[] = [];
    for (let k = 0; k < 9; k++) l.push(entry(l, "sora", "No.", { read: { bluff: "bluff", strategy: "hold_story", move: "deny", called: true } }));
    expect(codeReview(c, l, []).turns).toHaveLength(5);
  });
  const log = play([
    ["kai", "Cafe.", { claims: [{ slot: "kai.where", value: "maple_cafe" }] }],
    ["kai", "Fine, the docks.", { evidence: "ev-phone", claims: [{ slot: "kai.where", value: "dockyard" }] }],
    ["kai", "Again.", { evidence: "ev-phone" }],
  ]);
  const input = reviewInput(c, log, ["ev-phone"]);
  it("numbers turns from 1", () => expect(input.turns.map((t) => t.turn)).toEqual([1, 2, 3]));
  it("records each unlock once, at the turn it happened", () => expect(input.unlocks).toEqual([{ turn: 2, suspect: "kai", slot: "kai.where", by_evidence: "ev-phone" }]));
  it("marks the proven lie on the turn it was told", () => expect(input.turns[0].proven_lies).toEqual([{ slot: "kai.where", evidence: "ev-phone" }]));
  it("keeps grounded sentences", () => expect(keepGrounded({ turns: [{ turn: 2, why: "Shown the phone [2].", turning_point: "unlock" }], dropped: 0 }, log).turns).toHaveLength(1));
  it.each([
    [{ turn: 9, why: "x", turning_point: null }],
    [{ turn: 1, why: "cites [7]", turning_point: null }],
    [{ turn: 1, why: "  ", turning_point: null }],
  ])("drops an ungrounded sentence %j", (t) => {
    const r = keepGrounded({ turns: [t as never], dropped: 0 }, log);
    expect(r.turns).toHaveLength(0);
    expect(r.dropped).toBe(1);
  });
});

// ---------------------------------------------------------------- graph 4: fixes are verified by the real checker

describe("verified fixes", () => {
  it.each([
    [{ a: 1 }, [{ op: "add", path: "/b", value: 2 }], { a: 1, b: 2 }],
    [{ a: 1 }, [{ op: "replace", path: "/a", value: 3 }], { a: 3 }],
    [{ a: 1, b: 2 }, [{ op: "remove", path: "/b" }], { a: 1 }],
    [{ l: [1, 2] }, [{ op: "add", path: "/l/-", value: 3 }], { l: [1, 2, 3] }],
    [{ l: [1, 2] }, [{ op: "add", path: "/l/0", value: 0 }], { l: [0, 1, 2] }],
    [{ l: [1, 2] }, [{ op: "remove", path: "/l/0" }], { l: [2] }],
    [{ "a/b": 1 }, [{ op: "replace", path: "/a~1b", value: 2 }], { "a/b": 2 }],
  ])("applies %j + %j", (doc, ops, out) => expect(applyPatch(doc, ops)).toEqual(out));
  it.each([
    [[]],
    [[{ op: "move", path: "/a" }]],
    [[{ op: "replace", path: "/zz", value: 1 }]],
    [[{ op: "add", path: "/x/y/z", value: 1 }]],
    [[{ op: "remove", path: "/l/9" }]],
    ["not ops"],
  ])("refuses %j", (ops) => expect(applyPatch({ a: 1, l: [1] }, ops)).toBeNull());
  it("never edits the original", () => {
    const doc = { a: [1] };
    applyPatch(doc, [{ op: "add", path: "/a/-", value: 2 }]);
    expect(doc).toEqual({ a: [1] });
  });
  const broken = structuredClone(sampleCase) as unknown as { turnLimit: number };
  broken.turnLimit = 2;
  const issues = checkCase(broken).issues;
  it("the broken case really fails", () => expect(issues.map((i) => i.code)).toContain("TURN_LIMIT"));
  it("keeps a fix that clears the issue", () => expect(verifyFix(broken, issues, JSON.stringify([{ op: "replace", path: "/turnLimit", value: 20 }]))).toBe(true));
  it("drops a fix that does nothing", () => expect(verifyFix(broken, issues, JSON.stringify([{ op: "replace", path: "/turnLimit", value: 3 }]))).toBe(false));
  it("drops a fix that adds a new problem", () => expect(verifyFix(broken, issues, JSON.stringify([{ op: "replace", path: "/turnLimit", value: 20 }, { op: "replace", path: "/truth/culprit", value: "nobody" }]))).toBe(false));
  it("drops a patch that is not JSON", () => expect(verifyFix(broken, issues, "turnLimit = 20")).toBe(false));
  it("graph 4's shape of a case converts back to the same case", () => expect(fromCheckShape(sampleCase, toCheckShape(sampleCase))).toEqual(sampleCase));
  for (const v of blackDiamondVariants) it(`round-trips the ${v.truth.culprit} version through graph 4's shape`, () => expect(fromCheckShape(v, toCheckShape(v))).toEqual(v));
  it("a fix on a slot value list is applied to the real case", () => {
    const shaped = toCheckShape(sampleCase);
    const i = shaped.slots[0].values.length;
    const out = fromCheckShape(sampleCase, applyPatch(shaped, [{ op: "add", path: "/slots/0/values/-", value: { valueId: "new_place", label: "New place", aliases: ["new place"] } }])) as typeof sampleCase;
    expect(Object.keys(out.slots[0].values)).toHaveLength(i + 1);
    expect(out.slots[0].values.new_place.label).toBe("New place");
  });
});
