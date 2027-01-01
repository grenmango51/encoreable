import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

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
  const { formatid } = guess, model = new Battle({ formatid }), training = trainingFor(formatid);
  const unfit = [];
  for (const built of [guess, truth]) {
    for (const set of built.sets.flat()) set.level = 100;
    const { hits, chains } = await readHits({ built }, slots, turns, 0, { turn: 5, index });
    unfit.push(fitHits(model, hits, built.sets, { training, fixed: () => true, chains, steps: 0 }).unfit);
  }
  model.destroy();
  assert(unfit[0] > unfit[1], unfit.join());
};
