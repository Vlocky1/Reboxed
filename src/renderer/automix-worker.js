// Off the page's thread: how to go from one track to the next (shared/mix-plan.js). Hundreds of ways are
// tried beat by beat: on the page, the waveforms would stop for a moment.
import { blocksOf } from '../shared/mix-blocks.js';
import { planMix, playFor } from '../shared/mix-plan.js';

self.onmessage = ({ data: { id, a, b, aa, ab, play, o } }) => {
  let plan = null; let error = null;
  try {
    const A = blocksOf(a, aa); const B = blocksOf(b, ab);
    if (A && B) plan = planMix(a, b, A, B, { ...playFor(A, play), ...o });
  } catch (err) { error = String(err?.message ?? err); }
  self.postMessage({ id, plan, error });
};
