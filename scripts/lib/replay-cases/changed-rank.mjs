import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Raising Defence can change how much damage the holder took.
  // Lowering Speed can preserve both the hit and the earlier Attack boost.
  const game = played('gen9doublesou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Brave', evs: { atk: 252 }, ivs: { def: 0, spe: 0 }, moves: ['Close Combat', 'Protect', 'Bulk Up'] },
      { species: 'Ninetales', ability: 'Drought', nature: 'Timid', evs: { spe: 252 }, moves: ['Nasty Plot'] }],
    [{ species: 'Persian', ability: 'Limber', nature: 'Timid', evs: { spe: 252 }, moves: ['Charm', 'Rain Dance', 'Sunny Day'] },
      { species: 'Incineroar', ability: 'Intimidate', moves: ['Knock Off', 'Protect', 'Bulk Up'] }],
  ], ['team 12', 'team 12'], [
    ['move 1 2, move 1', 'move 1 1, move 1 1'],
    ['move 2, move 1', 'move 2, move 2'],
    ['move 3, move 1', 'move 3, move 3'],
  ], 0);
  for (const stat of ['atk', 'def']) assert(game.observed.includes('|-start|p1a: Great Tusk|protosynthesis' + stat));
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: '', ivs: { def: 0, spe: 0 } });
  Object.assign(ours[1], { item: '', nature: 'Timid' });
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [ours, game.sets[1]],
    known: [false, true], maxTrials: 9 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
