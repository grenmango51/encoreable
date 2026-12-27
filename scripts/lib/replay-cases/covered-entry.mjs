import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed ability speaks first. Correcting it exposes another
  // announcement at the same line, this time on the other entrant.
  const game = played('gen9doublesou', [
    [{ species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      { species: 'Corviknight', ability: 'Mirror Armor', moves: ['Protect'], evs: { spe: 252 } },
      { species: 'Grimmsnarl', ability: 'Prankster', item: 'Heavy-Duty Boots', moves: ['Protect'] }],
    [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web', 'Protect'] },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Surf'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', 'move 2, move 1']], 0);
  assert(game.observed.some(l => l.endsWith('|move: Sticky Web')));
  Object.assign(game.sets[0][2], { ability: 'Pressure', boxes: { ability: 'assumed' } });
  Object.assign(game.sets[0][3], { item: '', boxes: { item: 'assumed' } });
  const first = await searchReplay({ ...game, known: [false, true], maxTrials: 1 });
  assert.equal(first.built.report.diffs[0].actual, '|-ability|p1a: Corviknight|Pressure');
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 16 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
