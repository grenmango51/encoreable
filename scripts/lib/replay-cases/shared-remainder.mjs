import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Sceptile', ability: 'Overgrow', moves: ['Swords Dance', 'Endeavor'], evs: { hp: 156 } },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] }],
    [{ species: 'Tornadus', ability: 'Prankster', moves: ['Air Slash', 'Tailwind'], evs: { hp: 160 } },
      { species: 'Kingambit', ability: 'Defiant', moves: ['Swords Dance'], ivs: { hp: 19 }, evs: { atk: 4 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 2 1, move 1', 'move 2, move 1'], ['move 2 2, move 1', 'move 2, move 1']], 0);
  assert(game.observed.includes('|-damage|p1a: Sceptile|25/100'));
  assert(game.observed.includes('|-damage|p2a: Tornadus|24/100'));
  assert(game.observed.includes('|-damage|p2b: Kingambit|25/100'));
  const { sets, formatid } = game, turns = splitTurns(battleLines(game.observed));
  const index = turns[3].findIndex(line => line.startsWith('|-damage|p2b: Kingambit|'));
  assert(index > 0);
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { hits, chains } = await readHits({ built: game }, slots, turns, 0,
    { turn: 3, index, expected: turns[3][index], actual: turns[3][index] });
  const model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 100;
    const fit = (rows, steps = 0) => fitHits(model, rows, sets, { training: trainingFor(formatid), fixed: () => true, health: true, chains, steps });
    assert.equal(fit(hits).unfit, 0);
    // With these maxima each target alone can match the displayed
    // remainder, but the two targets need different whole numbers.
    sets[1][0].evs.hp = 128;
    sets[1][1].ivs.hp = 21;
    for (const turn of [2, 3]) assert.equal(fit(hits.filter(hit => hit.turn !== turn)).unfit, 0);
    assert(fit(hits).unfit > 0);
    assert.equal(fit(hits, 24000).unfit, 0);
  } finally { model.destroy(); }
};
