import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed ability leaves room to act first, but not also
  // to fit the hit, drain and both end-of-turn recoveries.
  const game = played('gen9ou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect'] },
     { species: 'Whimsicott', ability: 'Chlorophyll', moves: ['Moonblast', 'Giga Drain'], item: 'Life Orb',
       nature: 'Rash', evs: { hp: 112, spa: 152, spe: 244 }, ivs: { def: 11 } }],
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Stealth Rock'] },
     { species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask',
       moves: ['Growth', 'Trailblaze'], nature: 'Naughty', evs: { atk: 28, spd: 48 } }],
  ], ['team 12', 'team 12'], [['move 1', 'switch 2'], ['switch 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,426');
  const sets = readOff(game);
  sets[0][1].ability = 'Prankster';
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 36, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
