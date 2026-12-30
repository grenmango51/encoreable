import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The flinch must fall between a pivot and the opposing move.
  // Removing the extra item reveal alone still leaves it too late.
  const game = played('gen9doublesou', [
    [{ species: 'Sceptile', ability: 'Overgrow', moves: ['Shed Tail'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Meowscarada', ability: 'Overgrow', nature: 'Serious', evs: { hp: 252 }, moves: ['U-turn'] },
      { species: 'Gothitelle', ability: 'Competitive', moves: ['Protect'] }],
    [{ species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'], item: 'Leftovers' },
      { species: 'Hitmontop', ability: 'Technician', moves: ['Fake Out'] }],
  ], ['team 123', 'team 12'], [['move 1, move 1 1', 'move 1, move 1 2'], ['switch 3, pass', '']], 0, '1,2,3,2');
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Overgrow', item: '', nature: 'Serious', moves: ['Shed Tail'] });
  Object.assign(ours[1], { ability: 'Overgrow', item: '', nature: 'Serious', moves: ['U-turn', 'Trick Room'] });
  ours[1].boxes.standIns = ['Trick Room'];
  Object.assign(ours[2], { ability: 'Frisk', item: '', moves: ['Protect'] });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 22 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
