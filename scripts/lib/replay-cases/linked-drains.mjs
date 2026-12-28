import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, spare, bench }) => {
  // Either target alone can explain both turns with the other target's
  // rolls left free. Their heals have to go through the same intermediate HP.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind'], evs: { hp: 2, spd: 5 } },
      { species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'], evs: { hp: 24, spd: 12 } }, ...bench],
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Substitute', 'Matcha Gotcha'], evs: { hp: 21 } }, spare, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 2, move 1'], ['move 1, move 1', 'move 2, move 1']], 0);
  const { sets, formatid } = game, turns = splitTurns(battleLines(game.observed));
  const index = turns[3].findLastIndex(line => line.includes('[from] drain'));
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { hits, chains } = await readHits({ built: game }, slots, turns, 0,
    { turn: 3, index, expected: turns[3][index], actual: turns[3][index] });
  const model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 50;
    const fit = () => fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, chains, steps: 0 });
    assert.equal(fit().unfit, 0);
    sets[0][0].evs.hp = 4;
    sets[0][1].evs.hp = 13;
    sets[1][0].evs.hp = 27;
    assert(fit().unfit > 0);
  } finally { model.destroy(); }
};
