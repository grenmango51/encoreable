import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The target switches. The damage matches, but the first turn's
  // duration draw can mask a second fault, Heatran's guessed item.
  const game = played('gen9ou', [
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Outrage'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] },
      { species: 'Heatran', ability: 'Flash Fire', moves: ['Iron Defense'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0, '2,2,3,4');
  assert(game.observed.slice(game.observed.indexOf('|turn|3')).some(l => l.endsWith('[from] lockedmove')));
  for (const set of game.sets[1]) Object.assign(set, { level: 100, evs: { hp: 252, def: 0 } });
  game.sets[1][1].item = 'Leftovers';
  game.sets[1][1].boxes = { item: 'assumed' };
  const { built } = await searchReplay({ ...game, known: [true, false], sampleSeed: 2, maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
