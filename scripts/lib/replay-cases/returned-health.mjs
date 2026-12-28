import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  // The guessed item and smaller maximum fit the first two drains.
  // Recovery off the field separates them at the next drain.
  const play = (hp, iv, item) => played('gen9ou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Smooth Rock', moves: ['Stealth Rock'] },
      { species: 'Tornadus-Therian', ability: 'Regenerator', item: 'Heavy-Duty Boots', moves: ['U-turn'], evs: { hp, spe: 252 }, ivs: { hp: iv } }],
    [{ species: 'Chesnaught', ability: 'Bulletproof', item, moves: ['Spikes', 'Leech Seed', 'Spiky Shield'], evs: { hp: 252, def: 252 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 3'],
    ['switch 2', 'move 1'], ['switch 2', 'move 2']], 0);
  const guess = play(0, 12, 'Big Root'), truth = play(248, 31, '');
  const [was, turns] = [guess, truth].map(game => splitTurns(battleLines(game.observed)));
  const index = turns[5].findIndex((line, i) => line !== was[5][i]);
  assert.deepEqual(was.slice(0, 5), turns.slice(0, 5));
  assert.match(turns[5][index], /-damage.*Leech Seed/);
  const slots = guess.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const diff = { turn: 5, index, expected: turns[5][index], actual: was[5][index] };
  const read = await readHits({ built: guess }, slots, turns, 0, diff);
  const real = await readHits({ built: truth }, slots, turns, 0, diff);
  const missed = read.missedHP('p1 Tornadus');
  const max = r => r.lines.find(l => l.who === 'p1 Tornadus').max;
  assert(missed(max(read)) > missed(max(real)));
};
