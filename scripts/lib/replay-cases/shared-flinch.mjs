import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Either attacker could account for the first flinch. On the
  // next turn the second attacker never touches the target.
  const game = played('gen9doublesou', [
    [{ species: 'Primeape', ability: 'Vital Spirit', item: "King's Rock", moves: ['Seismic Toss'] },
     { species: 'Hariyama', ability: 'Guts', moves: ['Seismic Toss', 'Bulk Up'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 1', 'move 1, move 1'], ['move 1 1, move 2', 'move 1, move 1']], 0, '1,2,3,456');
  assert.equal(game.observed.filter(l => l === '|cant|p2a: Slowbro|flinch').length, 2);
  for (const set of game.sets[0]) Object.assign(set, { boxes: { item: 'assumed' }, item: '' });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
