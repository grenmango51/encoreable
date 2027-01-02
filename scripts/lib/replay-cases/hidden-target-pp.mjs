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
  // So was one that ran out while an Encore held its user to it, which then ends before its time. Who takes the Pressure
  // along can come in on the turn itself, and the last of its PP goes on the turn that shows it.
  const encored = played('gen9doublesou', [
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Thunderclap', 'Calm Mind'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }, { species: 'Whimsicott', ability: 'Prankster', moves: ['Cotton Guard', 'Encore'] }, { species: 'Kyurem', ability: 'Pressure', moves: ['Dragon Dance'] }],
  ], ['team 12', 'team 123'], [['move 1 1, move 1', 'switch 3, move 1'], ...Array(2).fill(['move 1 1, move 1', 'move 1, move 1']), ['move 1 1, move 1', 'move 1, move 2 1']], 0);
  assert(encored.observed.includes('|-end|p1a: Raging Bolt|Encore'), encored.observed.join('\n'));
  const { built: ended } = await searchReplay({ ...encored, known: [true, true], maxTrials: 1 });
  assert(ended.report.complete, JSON.stringify(ended.report.diffs[0]));
};
