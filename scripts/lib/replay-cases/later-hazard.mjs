import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const play = (item, hp, iv) => played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', evs: { def: 4 }, moves: ['Stealth Rock', 'Spikes', 'Calm Mind'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }],
    [{ species: 'Zapdos', ability: 'Pressure', item: 'Heavy-Duty Boots', moves: ['Agility'] },
      { species: 'Trevenant', ability: 'Harvest', item, evs: { hp, def: 4 }, ivs: { hp: iv }, moves: ['Leech Seed', 'Growth'] }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1'],
    ['switch 2', 'switch 2'], ['switch 2', 'switch 2'], ['move 3', 'move 1'],
    ['switch 2', 'switch 2'], ['switch 2', 'switch 2'],
  ], 0, '1,2,3,4');
  // A low maximum without an item matches both earlier gains and
  // every hazard until the last. Repairing the drain also needs HP.
  const game = play('Big Root', 252, 31), guess = play('', 0, 3);
  const a = battleLines(game.observed), b = battleLines(guess.observed);
  const at = a.findIndex((line, i) => line !== b[i]);
  assert.equal(a[at], '|-damage|p2a: Trevenant|48/100|[from] Spikes');
  assert.equal(b[at], '|-damage|p2a: Trevenant|47/100|[from] Spikes');
  Object.assign(guess.sets[1][1], { level: 100, boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, sets: guess.sets, known: [true, false], maxTrials: 12 });
  assert(result.built.report.complete);
};
