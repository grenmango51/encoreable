import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // Both damage displays match at a wrong maximum. The second
  // attack's recoil reveals it, even with its user's EVs pinned.
  const game = played('gen9nationaldex', [
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Impish', moves: ['Brave Bird', 'Defog'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Volcarona', ability: 'Swarm', nature: 'Bold', moves: ['Bug Buzz', 'Quiver Dance'], evs: { hp: 64, def: 252 } }],
  ], ['team 1', 'team 1'], [...Array.from({ length: 15 }, () => ['move 2', 'move 2']), ['move 1', 'move 1']], 0);
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[1][0].evs.hp = 252;
  for (const pin of [undefined, { id: 'p1:0', evs: game.sets[0][0].evs }]) {
    clearCensus();
    const start = await searchReplay({ ...game, pin, known: [false, false] }, null, { opening: 1 });
    const diff = start.built.report.diffs[0];
    assert.match(diff.expected, /45\/100.*Recoil/);
    assert.match(diff.actual, /43\/100.*Recoil/);
    const { built, work } = await start.more(() => true);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= 3, String(work.rebuilds));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  }
};
