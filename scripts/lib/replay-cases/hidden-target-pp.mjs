import assert from 'node:assert/strict';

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

  // Three of five went at the one that makes a move cost more: only then is there none left to use.
  const spent = played('gen9doublesou', [
    [{ species: 'Kingambit', ability: 'Defiant', moves: ['Sucker Punch'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] },
      { species: 'Clefable', ability: 'Unaware', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [...[1, 2, 1, 2, 1].map(at => [`move 1 ${at}, move 1`, 'move 1, move 1']), ['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1']], 0);
  assert.equal(spent.observed.filter(l => l.endsWith('|Sucker Punch||[still]')).length, 5);
  assert.equal(spent.observed.filter(l => /^\|move\|p1a: Kingambit\|Struggle\|/.test(l)).length, 2);
  const again = await searchReplay({ ...spent, known: [true, true], maxTrials: 1 });
  assert(again.built.report.complete, JSON.stringify(again.built.report.diffs[0]));
};
