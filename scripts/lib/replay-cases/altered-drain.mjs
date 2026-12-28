import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed item fits the hit but not the recovery. Changing it
  // spoils the hit until the search adjusts the attacker's spread too.
  const game = played('gen9nationaldex', [
    [{ species: 'Maractus', ability: 'Chlorophyll', moves: ['Giga Drain', 'Sunny Day', 'Growth'],
      evs: { hp: 120, spa: 252 }, nature: 'Modest', item: 'Big Root' }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic', 'Baneful Bunker'],
      evs: { hp: 252, spd: 36 }, nature: 'Calm', item: 'Black Sludge' }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 3', 'move 2'], ['move 2', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,1');
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null, { opening: 24, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
