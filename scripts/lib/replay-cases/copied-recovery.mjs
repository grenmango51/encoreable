import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The target copies the HP after three fixed hits and three heals.
  // Both maxima print 10%. Only one can then heal to 16%.
  const play = hp => played('gen9ou@@@hpsharefirstmod', [
    [{ species: 'Tinkaton', ability: 'Mold Breaker', item: 'Leftovers',
      evs: { atk: 252 }, moves: ['Endeavor', 'Swords Dance'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers',
      evs: { hp, spe: 252 }, nature: 'Timid', moves: ['Seismic Toss', 'Stealth Rock'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 2'], ['move 1', 'move 1']], 0);
  const game = play(252), trial = play(124), { sets, formatid } = game;
  const [turns, other] = [game, trial].map(g => splitTurns(battleLines(g.observed)));
  const index = turns[4].findIndex((line, i) => line !== other[4][i]);
  assert.match(turns[4][index], /^\|-heal\|p2a: Blissey\|16\/100/);
  const slots = sets.map(([{ name }], s) => ({ name, side: 'p' + (s + 1), s, i: 0 }));
  const { hits, chains } = await readHits({ built: game }, slots, turns, 0,
    { turn: 4, index, expected: turns[4][index], actual: turns[4][index] });
  const model = new Battle({ formatid });
  try {
    for (const set of sets.flat()) set.level = 100;
    const fit = (steps = 0) => fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, health: true, chains, steps });
    assert.equal(fit().unfit, 0);
    sets[1][0].evs.hp = 124;
    assert(fit().unfit > 0);
    assert.equal(fit(4000).unfit, 0);
  } finally { model.destroy(); }
};
