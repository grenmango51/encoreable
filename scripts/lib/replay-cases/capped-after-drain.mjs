import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // At lower Attack the drain leaves enough room for the whole
  // terrain heal. The replay shows a capped heal after the drain.
  const play = atk => played('gen9nationaldex', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Substitute', 'Drain Punch'], evs: { hp: 252, atk } }],
    [{ species: 'Archaludon', ability: 'Stamina', moves: ['Stealth Rock'], evs: { def: 104, hp: 248 }, nature: 'Bold' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const game = play(252), smaller = play(4);
  const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, name, side: 'p' + (s + 1) }));
  const turns = splitTurns(battleLines(game.observed));
  const read = built => readHits({ built }, slots, turns, 0, { turn: 2, index: turns[2].length - 1 });
  const expected = (await read(game)).lines.find(l => l.shared);
  const trial = await read(smaller), drain = trial.hits.find(h => h.exact?.of);
  assert(game.observed.includes('|-heal|p1a: Rillaboom|100/100|[from] Grassy Terrain'));
  assert(smaller.observed.includes('|-heal|p1a: Rillaboom|99/100|[from] Grassy Terrain'));
  const [least, most] = drain.exact.room(expected.max);
  assert(least <= expected.by && expected.by <= most);
};
