import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (spe, seed) => played('gen9ou', [0, spe].map(speed => [
    { species: 'Slowbro', ability: 'Regenerator', evs: { hp: 4, spe: speed }, moves: ['Calm Mind'] },
  ]), ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, seed);
  const trial = play(4), tied = play(0, '20,2,3,4');
  const [was, turns] = [trial, tied].map(game => splitTurns(battleLines(game.observed)));
  assert.deepEqual(was[1], turns[1]);
  const diff = { turn: 2, index: 0, expected: turns[2][0], actual: was[2][0] };
  assert.notEqual(diff.expected, diff.actual);
  const slots = trial.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const { paces } = await readHits({ built: trial }, slots, turns, 0, diff);
  assert.deepEqual(paces.map(({ fast, slow }) => [fast.slot.s, slow.slot.s]), [[1, 0], [0, 1]]);
};
