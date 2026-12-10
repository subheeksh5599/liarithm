// One call to each graph: checks the ids point at the right graphs and the answers fit their schemas.
import { blackDiamondVariants } from "../lib/cases/black-diamond";
import { sampleCase } from "../lib/cases/sample";
import { checkCase } from "../lib/checker";
import { runGraph, validateCheck, validateMove, validateRead, validateReview } from "../lib/graphs/client";
import { moveInput, readInput } from "../lib/graphs/steps";
import { reviewInput } from "../lib/graphs/review";
import { appendEntry } from "../lib/session";

process.env.SESSION_SECRET ||= "probe-only-secret-0123456789abcdef0123";
const c = blackDiamondVariants[0];
const only = process.argv[2];
const log = [appendEntry("p", [], { suspectId: "kai", question: "Where were you at eight?", evidence: null, line: "Maple Cafe, detective.", claims: [{ slot: "kai.where", value: "maple_cafe" }], guarded: false, brain: "p", voice: "p" })];
log.push(appendEntry("p", log, { suspectId: "kai", question: "Explain this.", evidence: "ev-phone", line: "Fine. The docks. A bet, nothing more.", claims: [{ slot: "kai.where", value: "dockyard" }], guarded: false, brain: "p", voice: "p" }));
const broken = { ...structuredClone(sampleCase), turnLimit: 2 };
const jobs = {
  read: () => runGraph("read", readInput(c, "kai", "Jin says he saw you at the docks at eight.", null, [], [], 2, null), validateRead),
  move: () => runGraph("move", moveInput(c, "kai", "Where were you at eight?", { bluff: "no_claim", strategy: "hold_story" }, [], []), validateMove),
  review: () => runGraph("review", reviewInput(c, log, ["ev-phone"]), validateReview, 150_000),
  check: () => runGraph("check", { ...broken, _issues: checkCase(broken).issues }, validateCheck, 150_000),
};
async function main() {
for (const [name, fn] of Object.entries(jobs)) {
  if (only && only !== name) continue;
  try {
    const r = await fn();
    console.log(name, "OK", r.ms, "ms run", r.runId, JSON.stringify(r.output).slice(0, 400), "usage", JSON.stringify(r.usage));
  } catch (e) {
    console.log(name, "FAIL", e instanceof Error ? e.message.slice(0, 400) : e);
  }
}
}
main();
