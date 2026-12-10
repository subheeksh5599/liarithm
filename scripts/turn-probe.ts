// One real turn through the live path: graph 1 reads, SERV decides, Dolphin speaks, the referee checks.
import { blackDiamondVariants } from "../lib/cases/black-diamond";
import { runTurn } from "../lib/turn";
process.env.SESSION_SECRET ||= "probe-only-secret-0123456789abcdef0123";
const c = blackDiamondVariants[0];
async function main() {
  for (const [q, ev] of [["Jin told me he saw you at the docks at eight.", null], ["Then explain this.", "ev-phone"]] as const) {
    const t0 = Date.now();
    const r = await runTurn(c, "kai", q, ev, ev ? [ev] : [], [], { level: 2, habits: null });
    console.log(JSON.stringify({ q, line: r.line, move: r.move.move, read: r.read, brain: r.brain, voice: r.voice, runs: r.runs, note: r.graphNote, ms: Date.now() - t0 }));
  }
}
main();
