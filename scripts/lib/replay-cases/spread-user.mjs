import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Here the user's item changes the set of targets before the
  // simulator checks whether any of them avoid the move.
  const game = played('gen9doublesou', [
    [{ species: 'Braviary-Hisui', ability: 'Sheer Force', item: 'Iron Ball', moves: ['Expanding Force'] },
      { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Follow Me'] }],
    [{ species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.some(l => l.endsWith('|[spread] p2a,p2b')));
  Object.assign(game.sets[0][0], { item: '', boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
