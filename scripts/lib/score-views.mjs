import benchmark from '../fixtures/benchmark.js';
import { expandedFormat } from './formats.mjs';
import { plantOf } from './replay-plants.mjs';

export const VIEWS = {
  'p2@p1': { infer: ['p2'], channel: 1 },
  'p1@p2': { infer: ['p1'], channel: 2 },
  'both@spectator': { infer: ['p1', 'p2'], channel: 0 },
  // Closed team sheets: the inferred side's sets read off the log
  // (`setsFromLog`), as a replay with no sheet gives them - its items,
  // abilities, natures and unseen moves assumed - from a player's screen.
  'p2@p1/closed': { infer: ['p2'], channel: 1, closed: true },
  'p1@p2/closed': { infer: ['p1'], channel: 2, closed: true },
  'both@spectator/closed': { infer: ['p1', 'p2'], channel: 0, closed: true },
};

/**
 * The benchmark is five tests, by how much a replay shows. Each has its own
 * cases, costs and verdict, so that none can hide a loss in another.
 */
export const TESTS = {
  'open-one': 'open sheets, one side known',
  'open-both': 'open sheets, neither side known',
  'closed-one': 'closed sheets, one side known',
  'closed-both': 'closed sheets, neither side known',
  'other-formats': 'the formats outside VGC',
};

/** The test a case belongs to: every case is in exactly one. */
export function testOf({ id, view }) {
  if (expandedFormat(plantOf(id)?.format)) return 'other-formats';
  const { infer, closed } = VIEWS[view];
  return `${closed ? 'closed' : 'open'}-${infer.length === 1 ? 'one' : 'both'}`;
}

export function benchmarkCases({ tier, only, views, tests = Object.keys(TESTS) }) {
  const { BATTLES } = benchmark;
  const picked = views.length < Object.keys(VIEWS).length;
  const battles = BATTLES.filter(b => (only ? only.includes(b.id) : tier !== 'quick' || b.quick || b.closedQuick.length));
  // Any generated battle's name plays it, so one outside the list can be graded too:
  // it has no baseline to compare with (`npm run mutate -- --hunt`).
  for (const id of only || []) {
    if (battles.some(b => b.id === id)) continue;
    if (/^fuzz:\d+$/.test(id) || plantOf(id)) battles.push({ id });
    else throw new Error(`${id} is not in the benchmark list`);
  }
  // The fast tier: every VGC battle from both players' views only.
  // A format with no team sheets has only the closed views. Closed cases with
  // neither side known, and the formats outside VGC, are graded in the full
  // tier; the quick slice has a cheap case of each (`closedQuick`).
  const sheetless = b => expandedFormat(plantOf(b.id)?.format);
  const shown = (b, view) => {
    if (only && picked && (VIEWS[view].closed || !sheetless(b))) return true;
    if (tier === 'quick' && !only) return VIEWS[view].closed ? b.closedQuick.includes(view) : b.quick;
    if (sheetless(b)) return VIEWS[view].closed && (tier === 'full' || !!only);
    if (VIEWS[view].closed && !b.closed) return false;
    if (view === 'both@spectator/closed' && b.endless) return false;
    return tier !== 'fast' || !!only || VIEWS[view].infer.length === 1;
  };
  return battles.flatMap(b => views.filter(view => shown(b, view)).map(view => ({ id: b.id, view })))
    .filter(c => tests.includes(testOf(c)));
}
