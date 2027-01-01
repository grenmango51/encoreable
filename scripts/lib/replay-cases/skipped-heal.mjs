import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // With the larger attack, the first heal fills the bar. The terrain
  // then heals nothing, and poison moves up one line in the trial.
  const play = atk => played('gen9doublesou', [
    [{ species: 'Arboliva', ability: 'Seed Sower', moves: ['Strength Sap', 'Leech Seed'], evs: { hp: 252 } },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Bite'], evs: { atk, hp: 1 }, ivs: { atk: 15 } },
      { species: 'Toxapex', ability: 'Merciless', moves: ['Toxic', 'Haze'], evs: { spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1 1'], ['move 2 2, move 1', 'move 2 1, move 2']], 0, '1,2,3,7');
  const game = play(0), trial = play(252), { formatid, sets } = game;
  const [turns, other] = [game, trial].map(g => splitTurns(battleLines(g.observed)));
  const poison = turns[1].findIndex(l => l.endsWith('|[from] psn'));
  assert.match(turns[1][poison - 1], /\[from\] Grassy Terrain$/);
  assert.equal(other[1][poison - 1], turns[1][poison]);
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ name, i, s, side: 'p' + (s + 1) })));
  const read = await readHits({ built: trial }, slots, turns, 0, { turn: 2, index: 1 });
  const model = new Battle({ formatid }), training = trainingFor(formatid);
  try {
    for (const set of [...sets.flat(), ...trial.sets.flat()]) set.level = 100;
    const fit = team => fitHits(model, read.hits, team, { training, fixed: () => true, health: true, steps: 0 });
    assert(fit(trial.sets).unfit > 0);
    assert.equal(fit(sets).unfit, 0);
  } finally { model.destroy(); }
};
