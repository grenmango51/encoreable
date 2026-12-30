import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Photon Geyser can fit the first hit on either attack. The
  // recoveries and the attack shown later favour a Special set.
  const game = played('gen9ou', [
    [{ species: 'Necrozma', ability: 'Prism Armor', nature: 'Modest', item: 'Power Herb',
      evs: { spa: 252 }, moves: ['Photon Geyser', 'Meteor Beam', 'Swords Dance'] }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Nasty Plot'] },
      { species: 'Gliscor', ability: 'Poison Heal', item: 'Toxic Orb', evs: { hp: 244 }, moves: ['Protect', 'Toxic'] }],
  ], ['team 1', 'team 12'], [
    ['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 3', 'switch 2'], ['move 3', 'switch 2'],
    ['move 3', 'move 1'], ['move 3', 'move 2'], ['move 2', 'switch 2'],
  ], 0, '1,2,3,4');
  assert(game.observed.some(l => l.includes('Gliscor|77/100 tox')));
  const { built } = await searchReplay({ ...game, battleDate: '2024-06-01', sets: readOff(game),
    known: [false, false] }, null, { opening: 20, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
