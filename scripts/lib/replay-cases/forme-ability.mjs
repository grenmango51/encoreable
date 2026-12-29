import assert from 'node:assert/strict';
import { abilitiesByStatus } from '../replay-teams.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Darmanitan', ability: 'Zen Mode', item: 'Wiki Berry', nature: 'Modest', moves: ['Endure'] }],
    [{ species: 'Excadrill', ability: 'Sand Rush', item: 'Choice Band', nature: 'Adamant', evs: { atk: 252 }, moves: ['Earthquake'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-formechange|p1a: Darmanitan|Darmanitan-Zen|'));
  const sets = readOff(game), holder = sets[0][0];
  assert.equal(holder.boxes.ability, 'assumed');
  assert.deepEqual(abilitiesByStatus(game.formatid, holder, ['Sheer Force', 'Zen Mode'], game.observed, 'p1'),
    ['Zen Mode', 'Sheer Force']);
  const { built } = await searchReplay({ ...game, battleDate: '2024-06-02', sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
