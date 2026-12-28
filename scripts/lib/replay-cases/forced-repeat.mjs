import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Tinkaton', ability: 'Mold Breaker', evs: { hp: 252, atk: 252, spe: 4 }, item: 'Choice Specs', moves: ['Swords Dance', 'Gigaton Hammer'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['switch 2', 'move 1'],
    ['move 2', 'move 1'], ['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-activate|p1a: Tinkaton|move: Struggle'));
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], game.sets[0][0], { item: 'Focus Sash' });
  Object.assign(sets[0][1], game.sets[0][1]);
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
