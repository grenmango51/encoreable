import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // At the lower maximum either hit fits and the second can account
  // for the reply, but only on a roll the first hit leaves no room for.
  const game = played('gen9doublesou', [
    [{ species: 'Sylveon', ability: 'Pixilate', item: 'Throat Spray', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Hyper Voice'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] }],
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Nasty Plot'] },
      { species: 'Araquanid', ability: 'Water Bubble', nature: 'Careful', evs: { hp: 16, spd: 252 }, moves: ['Iron Defense', 'Mirror Coat'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 2']], 0, '2,2,3,4');
  const { sets, formatid } = game, turns = splitTurns(battleLines(game.observed));
  const index = turns[2].findIndex(line => line.startsWith('|-damage|p1a: Sylveon|'));
  assert(index > 0);
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { hits, chains } = await readHits({ built: game }, slots, turns, 0,
    { turn: 2, index, expected: turns[2][index], actual: turns[2][index] });
  const model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 100;
    const fit = paths => fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, health: true, chains: paths, steps: 0 });
    assert.equal(fit(chains).unfit, 0);
    sets[1][1].evs.hp = 0;
    assert.equal(fit([]).unfit, 0);
    assert(fit(chains).unfit > 0);
  } finally { model.destroy(); }
};
