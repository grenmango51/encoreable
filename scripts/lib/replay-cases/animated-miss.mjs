import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, bench, spare }) => {
  const evs = { hp: 32 };
  const game = played('gen9championsbssregmd', [
    [{ species: 'Torkoal', ability: 'Drought', evs, moves: ['Solar Beam'] }, ...bench, spare],
    [{ species: 'Slowking', ability: 'Oblivious', evs, item: 'Bright Powder', moves: ['Slack Off'] }, ...bench, spare],
  ], ['team 123', 'team 123'], [['move 1', 'move 1']], 1, '1,2,3,1');
  assert(game.observed.some(l => l.startsWith('|-anim|') && l.endsWith('|[miss]')));
  const sets = [game.sets[0], readOff(game)[1]];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
