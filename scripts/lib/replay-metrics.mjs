/** Counts for one replay panel. An unfinished job is never a pass.
 * Report what completed views tell us separately from coverage. */
const fixed = value => +value.toFixed(5);

// Single queue commands run under timeout(1). Packed commands enforce the
// same deadline on each child and keep its failure separately.
export const timedOut = row => row.result === 'CRASH' &&
  /^(?:timeout after \d+s|(?:command exited with|exit) 124)\b/.test(row.error);

function interval(hits, n) {
  if (!n) return null;
  const z = 1.96, p = hits / n, d = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / d;
  const margin = z / d * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [p, centre - margin, centre + margin].map(fixed);
}

// Standard error of a ratio of totals. The contribution of a battle
// includes all its Pokémon and, when pooled, both players' readings.
// No independence assumption between slots or views of the same game.
function narrowing(rows) {
  const games = new Map();
  let seen = 0, narrower = 0, bits = 0;
  for (const r of rows) {
    const s = r.stats;
    if (!s?.seen) continue;
    const key = r.battle || r.id;
    const game = games.get(key) || { seen: 0, narrower: 0, bits: 0 };
    game.seen += s.seen;
    game.narrower += s.narrower;
    game.bits += s.bits;
    games.set(key, game);
    seen += s.seen;
    narrower += s.narrower;
    bits += s.bits;
  }
  const estimate = (field, total) => {
    if (!seen) return null;
    const mean = total / seen;
    const n = games.size;
    let ss = 0;
    for (const game of games.values()) ss += (game[field] - mean * game.seen) ** 2;
    return { mean: fixed(mean), se: n > 1 ? fixed(Math.sqrt(n / (n - 1) * ss) / seen) : null };
  };
  return {
    games: games.size, seen, narrower, fraction: estimate('narrower', narrower), bits: estimate('bits', bits),
  };
}

const hasTruth = r => ['recorded', 'mimic', 'planted', 'fuzz'].includes(r.kind);
const kept = r => !r.removed.length && !r.misread.length && !r.removedOutside?.length;

export function auditOutcomes(cases) {
  const pending = cases.filter(r => r.result === 'MISSING').length;
  const finished = cases.filter(r => !['MISSING', 'EXCLUDED'].includes(r.result));
  const passed = finished.filter(r => r.result === 'PASS');
  const summary = {
    pending, finished: finished.length, failed: finished.length - passed.length,
    timeouts: finished.filter(timedOut).length,
    wilson95: interval(passed.length, finished.length),
    passNarrowing: narrowing(passed),
  };
  // Only a graded, independently known team can test set retention.
  // A partial may expose a false exclusion too. Never credit missing
  // readings, author-supplied public guesses or a crashed view.
  if (!cases.some(hasTruth)) return summary;
  const assessed = finished.filter(r => hasTruth(r) && r.result !== 'CRASH' && r.stats &&
    Array.isArray(r.removed) && Array.isArray(r.misread) && Array.isArray(r.outside));
  const eligible = assessed.filter(r => !r.outside.length);
  const outside = assessed.filter(r => r.outside.length);
  const retained = eligible.filter(kept).length;
  summary.truth = {
    assessed: assessed.length, eligible: eligible.length, retained, wilson95: interval(retained, eligible.length),
    outside: outside.length, retainedOutside: outside.filter(kept).length,
    passNarrowing: narrowing(eligible.filter(r => r.result === 'PASS')),
  };
  return summary;
}
