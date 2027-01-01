import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A shorter list lets the attack work. Its second target was the
  // only one still standing when the partner called it again.
  const game = played('gen9doublesou', [
    [{ species: 'Oranguru', ability: 'Telepathy', moves: ['Calm Mind', 'Instruct'] },
      { species: 'Ambipom', ability: 'Technician', moves: ['Protect', 'Last Resort'] }],
    ['Magikarp', 'Feebas'].map(species => ({ species, ability: 'Swift Swim', level: 20, moves: ['Splash'] })),
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2 -2, move 2 2', 'move 1, move 1']], 0);
  assert.deepEqual(game.observed.filter(l => l.includes('|Last Resort|')).map(l => l.split('|')[4]), ['p2b: Feebas', 'p2a: Magikarp']);
  const sets = readOff(game);
  sets[0][1].moves = ['Protect', 'Last Resort', 'Knock Off'];
  sets[0][1].boxes.standIns = ['Knock Off'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
