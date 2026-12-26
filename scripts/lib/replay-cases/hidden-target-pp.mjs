import assert from '../soft-assert.mjs';

// Two targets fail alike, but only one leaves enough PP for every use.
export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Kingambit', ability: 'Defiant', moves: ['Sucker Punch', 'Protect'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense', 'Brave Bird'] },
      { species: 'Clefable', ability: 'Unaware', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [...Array(7).fill(['move 1 2, move 1', 'move 1, move 1']), ['move 1 1, move 1', 'move 2 1, move 1']], 0);
  assert.equal(game.observed.filter(l => l.endsWith('|Sucker Punch||[still]')).length, 7);
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
