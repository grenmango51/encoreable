import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A replaced priority move puts the user ahead of a faster opponent.
  // It can take that place only if it also avoids the earlier flinch.
  const game = played('gen9doublesou', [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Protect', 'Encore'], evs: { spe: 252 }, nature: 'Timid' },
      { species: 'Terrakion', ability: 'Justified', moves: ['Swords Dance', 'Quick Attack'], item: 'Covert Cloak',
        evs: { hp: 252, atk: 252 }, nature: 'Jolly' }],
    [{ species: 'Tornadus', ability: 'Defiant', moves: ['Tailwind', 'Agility'], evs: { spe: 252 }, nature: 'Timid' },
      { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] },
      { species: 'Incineroar', ability: 'Blaze', moves: ['Fake Out'] }],
  ], ['team 12', 'team 123'], [['move 1, move 1', 'move 1, switch 3'], ['move 2 -2, move 2 1', 'move 2, move 1 2']], 0, '1,2,3,7');
  assert(game.observed.includes('|-start|p1b: Terrakion|Encore'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Prankster', nature: 'Timid', evs: { spe: 252 } });
  Object.assign(ours[1], { item: '', nature: 'Jolly', moves: ['Swords Dance', 'Protect'], evs: { hp: 252, atk: 252 } });
  ours[1].boxes.standIns = ['Protect'];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
