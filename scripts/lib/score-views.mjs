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

export function benchmarkCases({ tier, only, views }) {
  const { BATTLES } = benchmark;
  const picked = views.length < Object.keys(VIEWS).length;
  const battles = BATTLES.filter(b => (only ? only.includes(b.id) : tier !== 'quick' || b.quick));
  // Any generated battle's name plays it, so one outside the list can be graded too:
  // it has no baseline to compare with (`npm run mutate -- --hunt`).
  for (const id of only || []) {
    if (battles.some(b => b.id === id)) continue;
    if (/^fuzz:\d+$/.test(id) || plantOf(id)) battles.push({ id });
    else throw new Error(`${id} is not in the benchmark list`);
  }
  // The fast tier: every battle from both players' views only. The
  // spectator's cases are nine tenths of the full tier's work and its longest
  // ones take hours, while a player's view takes minutes and shows most of
  // what a change breaks; the full tier still grades everything before a
  // merge.
  // A format with no team sheets has only the closed views, and only the full
  // tier grades it. A closed spectator's VGC case runs when asked for by name.
  const sheetless = b => expandedFormat(plantOf(b.id)?.format);
  const shown = (b, view) => (sheetless(b) ? VIEWS[view].closed && (tier === 'full' || !!only)
    : view === 'both@spectator/closed' ? picked && !!only : VIEWS[view].closed
    ? (tier === 'quick' && !only ? (b.closedQuick || []).includes(view) : b.closed || (picked && !!only))
    : tier !== 'fast' || only || VIEWS[view].infer.length === 1);
  return battles.flatMap(b => views.filter(view => shown(b, view)).map(view => ({ id: b.id, view })));
}
