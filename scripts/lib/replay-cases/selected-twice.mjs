import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Swords Dance', 'Agility', 'Bug Bite'] }],
    ['Slowbro', 'Slowking'].map(species => ({ species, ability: 'Regenerator', item: 'Leppa Berry', moves: ['Calm Mind'], level: 5 })),
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1'],
    ['', 'switch 2'], ['move 3', 'move 1']], 0);
  assert.deepEqual(game.observed.filter(l => l.endsWith('|[consumed]')).map(l => l.split('|')[4]), ['Swords Dance', 'Agility']);
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], game.sets[0][0], { moves: ['Swords Dance', 'Bug Bite', 'Agility'] });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
