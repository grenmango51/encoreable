import assert from '../soft-assert.mjs';

// No roll can make the supplied team announce an item it lacks. Two
// different seeds should agree on the stop and move on to wider trials.
export default async function ({ played, searchReplay }) {
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Dondozo', item: 'White Herb', ability: 'Unaware', moves: ['Curse'] }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Rain Dance'] },
      { species: 'Hatterene', ability: 'Magic Bounce', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  const known = [true, true];
  assert((await searchReplay({ ...game, known })).built.report.complete);
  game.sets[0][1].item = '';
  const steps = [];
  const { built, work } = await searchReplay({ ...game, known, onProgress: m => steps.push(m) });
  assert(!built.report.complete);
  assert.equal(built.report.diffs[0].expected, '|-enditem|p1b: Dondozo|White Herb');
  assert.equal(steps.filter(s => s.startsWith('Starting the replay over')).length, 1);
  assert(steps.some(s => s.startsWith('Searching on from turn')));
  assert(work.rebuilds <= 32);
}
