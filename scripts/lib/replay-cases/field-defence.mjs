import assert from 'node:assert/strict';
import { statHints } from '../inference/replay-search.mjs';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // The same attack before, during and after a field effect. Its
  // requested defence stays the same, but its stored input changes.
  const game = played('gen9ou', [
    [{ species: 'Azelf', ability: 'Levitate', moves: ['Wonder Room', 'Swift'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [2, 1, 2, 1, 2].map(n => ['move ' + n, 'move 1']), 0);
  const turns = splitTurns(battleLines(game.observed));
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const index = turns[5].findIndex(line => line.startsWith('|-damage|'));
  const { hits } = await readHits({ built: game }, slots, turns, 0, { turn: 5, index });
  assert.deepEqual(hits.map(hit => hit.against.stat), ['spd', 'def', 'spd']);

  const hit = hits[1], line = turns[hit.turn][hit.index];
  const hints = await statHints({ built: game, score: [3, hit.index, -1] }, slots, 0,
    { turn: 3, index: hit.index, expected: line, actual: line });
  assert.equal(hints.readings(hit.target).find(read => !read.raises).stat, 'def');

  for (const set of game.sets.flat()) set.level = 100;
  game.sets[1][0].evs.def = 0;
  const start = await searchReplay({ ...game, known: [true, false] }, null, { opening: 1 });
  assert.equal(start.built.report.diffs[0].turn, 3);
  let orders = 0;
  const fixed = await start.more(() => ++orders === 2);
  assert(fixed.built.report.complete, JSON.stringify(fixed.built.report.diffs[0]));
  assert(fixed.picks[1][0].def > 0);
};
