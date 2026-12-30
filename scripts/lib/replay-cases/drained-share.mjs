import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // At 76 and 120 HP EVs twelve roll pairs match the first turn,
  // none the split. At 64 and 116 three pairs match the split,
  // six paths the next drain and none the second split.
  const game = played('gen9ou', [
    [{ species: 'Deoxys-Defense', ability: 'Pressure', item: 'Leftovers', evs: { hp: 68, atk: 200, spd: 188 },
      moves: ['Pain Split', 'Knock Off', 'Spikes'] }],
    [{ species: 'Hatterene', ability: 'Magic Bounce', item: 'Leftovers', evs: { hp: 116, spa: 48, def: 120 },
      nature: 'Calm', moves: ['Draining Kiss', 'Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,1');
  const { sets, formatid } = game, turns = splitTurns(battleLines(game.observed));
  const slots = sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 100;
    for (const [turn, hp, other] of [[2, 76, 120], [4, 64, 116]]) {
      const index = turns[turn].length - 1, expected = turns[turn][index];
      const { hits, chains, splits } = await readHits({ built: game }, slots, turns, 0, { turn, index, expected, actual: expected });
      const fit = (a, b) => {
        sets[0][0].evs.hp = a;
        sets[1][0].evs.hp = b;
        return fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, health: true, chains, splits, steps: 0 });
      };
      assert.equal(fit(68, 116).unfit, 0);
      assert(fit(hp, other).unfit > 0);
    }
  } finally { model.destroy(); }
};
