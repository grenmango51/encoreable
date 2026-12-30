import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A low-priority choice puts the frozen Cresselia after Froslass
  // on the first turn but lets Gardevoir go ahead on the second.
  const game = played('gen9doublesou', [
    [{ species: 'Froslass', ability: 'Cursed Body', moves: ['Ice Beam', 'Spikes'] },
     { species: 'Gardevoir', ability: 'Synchronize', moves: ['Protect', 'Calm Mind'] }],
    [{ species: 'Cresselia', ability: 'Levitate', nature: 'Timid', item: 'Leftovers',
       evs: { hp: 252 }, moves: ['Calm Mind', 'Trick Room'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Protect', 'Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 2']], 0, '1,2,3,66');
  assert.equal(game.observed.filter(l => l === '|cant|p2a: Cresselia|frz').length, 2);
  game.sets[1][0].evs.spe = 252;
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
