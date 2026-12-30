import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance', 'Earthquake'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
    [{ species: 'Pikachu', ability: 'Static', moves: ['Protect', 'Thunderbolt'] },
      { species: 'Pichu', ability: 'Static', moves: ['Protect', 'Thunderbolt'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2 1, move 2 1']], 0, '1,2,3,2');
  // Each lock on its own forces another Protect before the double knockout.
  assert.equal(game.observed.filter(l => l.startsWith('|faint|p2')).length, 2);
  const [, foes] = readOff(game);
  for (const set of foes) Object.assign(set, {
    moves: ['Protect', 'Thunderbolt'], ability: 'Static', nature: 'Serious', item: 'Choice Specs',
  });
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], foes], known: [true, false], maxTrials: 15 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
