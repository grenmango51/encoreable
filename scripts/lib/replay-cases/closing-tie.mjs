import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const mon = (species, ability) => ({ species, ability, item: 'Leftovers', moves: ['Substitute'], evs: { hp: 252, spe: 100 } });
  const game = played('gen9ou', [[mon('Milotic', 'Competitive')], [mon('Gyarados', 'Moxie')]],
    ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,18');
  const order = game.observed.filter(l => /^\|(move|-heal)\|/.test(l)).map(l => l.split('|')[2].slice(0, 2));
  assert.deepEqual(order, ['p1', 'p2', 'p2', 'p1']);
  const sets = [game.sets[0], readOff(game)[1]];
  Object.assign(sets[1][0], game.sets[1][0], { evs: { hp: 252, spe: 0 } });
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
