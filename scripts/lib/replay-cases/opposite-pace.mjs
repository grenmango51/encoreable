import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { trainingFor } from '../replay-teams.mjs';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // The leads trade places between turns, so they are as fast as one another.
  const play = spe => played('gen9doublesou', [0, spe].map((speed, s) => [
    { species: 'Slowbro', ability: 'Regenerator', evs: { hp: 4, spe: speed }, moves: ['Calm Mind'] },
    s ? { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] } :
      { species: 'Snorlax', nature: 'Brave', ability: 'Thick Fat', moves: ['Amnesia'] },
  ]), ['team 12', 'team 12'], Array(2).fill(['move 1, move 1', 'move 1, move 1']), 0);
  const trial = play(4), tied = play(0);
  const [was, turns] = [trial, tied].map(game => splitTurns(battleLines(game.observed)));
  assert.deepEqual(was[1], turns[1]);
  const diff = { turn: 2, index: 0, expected: turns[2][0], actual: was[2][0] };
  assert.notEqual(diff.expected, diff.actual);
  const slots = trial.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { paces, hits } = await readHits({ built: trial }, slots, turns, 0, diff);
  for (const [a, b] of [[0, 2], [2, 0]]) assert(paces.some(({ fast, slow }) => fast.slot === slots[a] && slow.slot === slots[b]));
  const { sets, formatid } = trial, model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 100;
    const fit = fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, paces, steps: 600 });
    assert.equal(fit.unpaced, 0);
    for (const { slot, patch } of fit) Object.assign(sets[slot.s][slot.i], patch);
  } finally { model.destroy(); }
  const { built } = await searchReplay({ ...tied, sets, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
