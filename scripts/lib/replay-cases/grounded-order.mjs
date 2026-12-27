import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // With the trial's Speed, restoring the item puts the second
  // recipient first when both replacements meet the hazard.
  const game = played('gen9doublesou', [
    [{ species: 'Eevee', ability: 'Run Away', moves: ['Growl'], level: 10 },
      { species: 'Pikachu', ability: 'Static', moves: ['Growl'], level: 10 },
      { species: 'Empoleon', ability: 'Competitive', moves: ['Protect'] },
      { species: 'Zapdos-Galar', ability: 'Defiant', item: 'Iron Ball', moves: ['Drill Peck'] }],
    [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web'] },
      { species: 'Hatterene', ability: 'Magic Bounce', moves: ['Dazzling Gleam'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', '']], 0);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|-activate|')).map(l => l.split('|')[2]),
    ['p1a: Empoleon', 'p1b: Zapdos']);
  for (const set of game.sets[0]) set.level ??= 100;
  Object.assign(game.sets[0][3], { item: '', nature: 'Jolly', evs: { spe: 252 }, boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
