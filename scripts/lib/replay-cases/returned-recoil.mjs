import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed Big Root fits Drain Punch but leaves too much HP for
  // the knockout to produce the observed recoil. Both earlier hits
  // must fit with the item removed.
  const game = played('gen9ou', [
    [{ species: 'Garganacl', ability: 'Purifying Salt', moves: ['Salt Cure'], evs: { hp: 252, def: 252 } },
      { species: 'Corviknight', ability: 'Pressure', item: 'Rocky Helmet', moves: ['Brave Bird'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Okidogi', ability: 'Guard Dog', moves: ['Taunt', 'Drain Punch', 'Knock Off'], evs: { hp: 4, atk: 252 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 3']], 0);
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 75 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
