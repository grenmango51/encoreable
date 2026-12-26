import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A previous drop makes Speed possible, but both defences also
  // have to be bred low. The unboosted stats alone have no solution.
  const game = played('gen9doublesou', [
    [{ species: 'Brute Bonnet', ability: 'Protosynthesis', moves: ['Spore'],
      nature: 'Jolly', evs: { spe: 252, hp: 252 }, ivs: { def: 25, spd: 25 } },
      { species: 'Whimsicott', ability: 'Prankster', moves: ['Sunny Day'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Body Press'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1 1']], 0);
  assert(game.observed.some(l => l.endsWith('|protosynthesisspe')));
  const [[mon]] = game.sets;
  mon.evs = { atk: 252, hp: 252 };
  mon.ivs = { def: 31, spd: 31 };
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
