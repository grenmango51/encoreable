import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const play = item => played('gen9nationaldex', [
    [{ species: 'Heatran', ability: 'Flash Fire', moves: ['Magma Storm'], evs: { hp: 224 }, ivs: { spe: 0 } },
      { species: 'Gliscor', ability: 'Poison Heal', moves: ['Toxic', 'Swords Dance'] }],
    [{ species: 'Eldegoss', ability: 'Regenerator', item, nature: item ? 'Timid' : 'Calm',
        evs: item ? { hp: 216, spe: 140 } : { spd: 192, spe: 252 }, ivs: { hp: item ? 31 : 13 },
        moves: ['Leech Seed', 'Worry Seed'] },
      { species: 'Thwackey', ability: 'Grassy Surge', moves: ['Swords Dance'] }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 2', 'switch 2'], ['move 1', 'switch 2'], ['move 2', 'move 2'],
  ], 0, '1,2,3,3');
  // A larger drain on a larger maximum gives the same percentages
  // through a switch and two recoveries, then a smaller one on poison.
  const game = play('Big Root'), guess = play('');
  const a = battleLines(game.observed), b = battleLines(guess.observed);
  const at = a.findIndex((line, i) => line !== b[i]);
  assert.equal(a[at], '|-damage|p2a: Eldegoss|60/100 tox|[from] psn');
  assert.equal(b[at], '|-damage|p2a: Eldegoss|61/100 tox|[from] psn');
  Object.assign(guess.sets[1][0], { boxes: { item: 'assumed' }, level: 100 });
  const result = await searchReplay({ ...game, sets: guess.sets, known: [true, false], maxTrials: 15 });
  assert(result.built.report.complete);
};
