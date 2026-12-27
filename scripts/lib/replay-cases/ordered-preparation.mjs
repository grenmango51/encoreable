import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Pikachu', ability: 'Static', moves: ['Growl'] },
      { species: 'Slowking-Galar', ability: 'Regenerator', moves: ['Protect', 'Chilly Reception'] },
      { species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'] }],
    [{ species: 'Amoonguss', ability: 'Regenerator', nature: 'Timid', moves: ['Spore', 'Growth'] },
      { species: 'Clefable', ability: 'Magic Guard', moves: ['Calm Mind'] }],
  ], ['team 132', 'team 12'], [
    ['switch 3, move 1', 'move 1 1, move 1'], ['move 1, move 1', 'move 2, move 1'],
    ['move 2, move 1', 'move 2, move 1'], ['move 2, move 1', 'move 2, move 1'],
  ], 0, '1,2,3,1');
  assert.equal(game.observed.filter(l => l === '|cant|p1a: Slowking|slp').length, 3);
  assert.equal(game.observed.filter(l => l === '|-prepare|p1a: Slowking|Chilly Reception|[premajor]').length, 2);
  // This guess puts the first refusal first. The next two come last.
  const [ours] = readOff(game);
  Object.assign(ours[1], { evs: { spe: 252 }, nature: 'Timid' });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
