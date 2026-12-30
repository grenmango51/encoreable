import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both Attacks heal Sinistcha from 41% to 94%. One point
  // separates a full recovery from 99% after the next heal.
  const play = atk => played('gen9nationaldex', [
    [{ species: 'Sinistcha', ability: 'Heatproof', nature: 'Modest', item: 'Leftovers',
      evs: { hp: 252, spd: 4 }, moves: ['Strength Sap'] }],
    [{ species: 'Moltres', nature: 'Bold', ability: 'Flame Body', ivs: { atk }, evs: { spe: 4 }, moves: ['Fire Blast'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,6');
  const game = play(0), trial = play(1), { sets, formatid } = game;
  const [turns, other] = [game, trial].map(g => splitTurns(battleLines(g.observed)));
  const index = turns[1].findIndex((line, i) => line !== other[1][i]);
  const diff = { turn: 1, index, expected: turns[1][index], actual: other[1][index] };
  assert.match(diff.expected, /99\/100.*Leftovers/);
  assert.match(diff.actual, /100\/100.*Leftovers/);
  const slots = sets.map(([{ name }], s) => ({ name, side: 'p' + (s + 1), s, i: 0 }));
  const read = await readHits({ built: trial }, slots, turns, 0, diff);
  const model = new Battle({ formatid }), training = trainingFor(formatid);
  try {
    for (const set of [...sets.flat(), ...trial.sets.flat()]) set.level = 100;
    const fit = team => fitHits(model, read.hits, team, { training, fixed: () => true, health: true, chains: read.chains, steps: 0 });
    assert(fit(trial.sets).unfit > 0);
    assert.equal(fit(sets).unfit, 0);
    assert(rollsFor(model, { ...read, jointRolls: true }, [], sets, trial.sets, training));
  } finally { model.destroy(); }
};
