import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A low-priority guess puts the sleeping Pokémon after both actors.
  // Restoring an ordinary choice puts it ahead of both until the ally
  // has its Speed item back.
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] },
      { species: 'Deoxys-Speed', ability: 'Pressure', moves: ['Calm Mind'], evs: { hp: 252 }, nature: 'Modest' },
      { species: 'Kleavor', ability: 'Sharpness', item: 'Choice Scarf', moves: ['Swords Dance'], evs: { spe: 252 }, nature: 'Jolly' }],
    [{ species: 'Breloom', ability: 'Technician', moves: ['Spore', 'Bulk Up'], evs: { spe: 252 }, nature: 'Jolly' },
      { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 132', 'team 12'], [['switch 3, move 1', 'move 1 1, move 1'], ['move 1, move 1', 'move 2, move 1']], 0, '1,2,3,7');
  assert(game.observed.includes('|cant|p1a: Deoxys|slp'));
  const [ours] = readOff(game);
  Object.assign(ours[1], { item: '', nature: 'Modest', moves: ['Counter'], evs: { hp: 252 } });
  ours[1].boxes.standIns = ['Counter'];
  Object.assign(ours[2], { ability: 'Sharpness', item: '', nature: 'Jolly', moves: ['Swords Dance'], evs: { spe: 252 } });
  ours[2].boxes.standIns = [];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 24 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
