import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // The target's damage fits until recoil distinguishes either two
  // nearby maxima or, with both maxima correct, two attack spreads.
  const early = (hp, atk) => played('gen3ou', [
    [{ species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', nature: 'Impish', moves: ['Spikes'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Jirachi', ability: 'Serene Grace', nature: 'Bold', moves: ['Double-Edge', 'Cosmic Power'], evs: { hp, atk, def: 180 } }],
  ], ['move 1', 'move 2'], [...Array.from({ length: 14 }, () => ['move 1', 'move 2']),
    ...Array.from({ length: 6 }, () => ['move 1', 'move 1'])], 0, '1,2,3,3');
  const points = played('gen9championsnationaldex', [
    [{ species: 'Skarmory', ability: 'Sturdy', item: 'Leftovers', nature: 'Impish', moves: ['Spikes'], evs: { hp: 32, def: 32 } }],
    [{ species: 'Staraptor', ability: 'Intimidate', nature: 'Bold', moves: ['Brave Bird', 'Roost', 'Agility'], evs: { hp: 28, def: 28 } }],
  ], ['team 1', 'team 1'], [...Array.from({ length: 14 }, () => ['move 1', 'move 3']),
    ...Array.from({ length: 6 }, (_, i) => ['move 1', i === 4 ? 'move 2' : 'move 1'])], 0);
  for (const [game, hp] of [[early(204, 0), 252], [early(252, 16), 252], [points, 32]]) {
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[1][0].evs, { hp, atk: 0 });
    clearCensus();
    const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
    assert(start.built.report.diffs[0].expected.includes('[from] Recoil'));
    const { built, work } = await start.more(() => true);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= 3, String(work.rebuilds));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  }
};
