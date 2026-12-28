import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bug Bite', 'Swords Dance'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', item: 'Leppa Berry', moves: ['Calm Mind'], level: 5 }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-activate|p1a: Scizor|item: Leppa Berry|Bug Bite|[consumed]'));
  const sets = [readOff(game)[0], game.sets[1]];
  assert.notEqual(sets[0][0].boxes.item, 'read');
  Object.assign(sets[0][0], game.sets[0][0], { moves: ['Swords Dance', 'Bug Bite'] });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
