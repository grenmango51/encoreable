import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Changing the entrant's ability removes the item announcement,
  // but the next line still disagrees until its partner moves first.
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
      { species: 'Snorlax', ability: 'Gluttony', nature: 'Jolly', evs: { spe: 252 }, moves: ['Curse'] },
      { species: 'Gothitelle', ability: 'Competitive', moves: ['Protect'] }],
    [{ species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'], item: 'Leftovers' },
      { species: 'Slowpoke', ability: 'Regenerator', moves: ['Amnesia'] }],
  ], ['team 123', 'team 12'], [['switch 3, move 1', 'move 1, move 1']], 0, '1,2,3,2');
  const [ours] = readOff(game);
  Object.assign(ours[1], { ability: 'Gluttony', item: '', nature: 'Serious', moves: ['Curse'] });
  Object.assign(ours[2], { ability: 'Frisk', item: '', moves: ['Protect'] });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
