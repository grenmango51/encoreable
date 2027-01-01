import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const play = (...entrants) => played('gen9doublesou', [
    [{ species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      ...entrants],
    [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web', 'Protect'] },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Surf'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', 'move 2, move 1']], 0);
  // The guessed ability speaks first. Correcting it exposes another
  // announcement at the same line, this time on the other entrant.
  const game = play(
    { species: 'Corviknight', ability: 'Mirror Armor', moves: ['Protect'], evs: { spe: 252 } },
    { species: 'Grimmsnarl', ability: 'Prankster', item: 'Heavy-Duty Boots', moves: ['Protect'] });
  assert(game.observed.some(l => l.endsWith('|move: Sticky Web')));
  Object.assign(game.sets[0][2], { ability: 'Pressure', boxes: { ability: 'assumed' } });
  Object.assign(game.sets[0][3], { item: '', boxes: { item: 'assumed' } });
  const first = await searchReplay({ ...game, known: [false, true], maxTrials: 1 });
  assert.equal(first.built.report.diffs[0].actual, '|-ability|p1a: Corviknight|Pressure');
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 16 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // The first activation and its stat change already match. A
  // guessed item silently prevents the second entrant's activation.
  const second = play(
    { species: 'Pecharunt', ability: 'Poison Puppeteer', moves: ['Protect'], evs: { spe: 252 } },
    { species: 'Walking Wake', ability: 'Protosynthesis', moves: ['Protect'] });
  Object.assign(second.sets[0][3], { item: 'Heavy-Duty Boots', boxes: { item: 'assumed' } });
  const start = await searchReplay({ ...second, known: [false, true], maxTrials: 1 });
  assert.equal(start.built.report.diffs[0].expected, '|-activate|p1b: Walking Wake|move: Sticky Web');
  const { built } = await searchReplay({ ...second, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
