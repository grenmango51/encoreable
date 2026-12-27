import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { trainingFor } from '../replay-teams.mjs';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  const play = (spe, seed) => played('gen9ou', [0, spe].map(speed => [
    { species: 'Slowbro', ability: 'Regenerator', evs: { hp: 4, spe: speed }, moves: ['Calm Mind'] },
  ]), ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, seed);
  const trial = play(4), tied = play(0, '20,2,3,4');
  const [was, turns] = [trial, tied].map(game => splitTurns(battleLines(game.observed)));
  assert.deepEqual(was[1], turns[1]);
  const diff = { turn: 2, index: 0, expected: turns[2][0], actual: was[2][0] };
  assert.notEqual(diff.expected, diff.actual);
  const slots = trial.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const { paces, hits } = await readHits({ built: trial }, slots, turns, 0, diff);
  assert.equal(paces.length, 2);
  const { sets, formatid } = trial, model = new Battle({ formatid });
  try {
    for (const [set] of sets) set.level = 100;
    const fit = fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, paces, steps: 600 });
    assert.equal(fit.unpaced, 0);
    for (const { slot, patch } of fit) Object.assign(sets[slot.s][slot.i], patch);
  } finally { model.destroy(); }
  const { built } = await searchReplay({ ...tied, sets, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
