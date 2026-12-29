import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed healing item fits the drain with Gyarados at a lower
  // maximum. After Leftovers the fixed hit needs it back up again.
  const game = played('gen9ou', [
    [{ species: 'Glimmora', gender: 'M', ability: 'Toxic Debris', moves: ['Toxic Spikes'] },
      { species: 'Gyarados', gender: 'M', ability: 'Moxie', item: 'Leftovers', nature: 'Adamant',
        moves: ['Splash', 'Earthquake', 'Dragon Dance'], evs: { atk: 120 } }],
    [{ species: 'Alomomola', gender: 'F', ability: 'Regenerator', moves: ['Protect'] },
      { species: 'Sinistcha', ability: 'Hospitality', nature: 'Modest',
        moves: ['Calm Mind', 'Matcha Gotcha', 'Night Shade', 'Protect'], evs: { spe: 100 } }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 4'],
    ['move 2', 'move 2'], ['move 3', 'move 3']], 0, '1,2,3,6');
  assert(game.observed.includes('|-damage|p1a: Gyarados|38/100'));
  const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null,
    { opening: 30, pause: true });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
