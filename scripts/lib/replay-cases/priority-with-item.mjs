import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Giving up the guessed priority ability lets Weavile go first.
  // Keeping the guessed item then loses the earlier Taunt.
  const game = played('gen9ou', [
    [{ species: 'Grafaiai', ability: 'Unburden', moves: ['Taunt', 'Knock Off', 'Parting Shot'],
      evs: { atk: 252, spe: 252 }, nature: 'Jolly' },
      { species: 'Mew', ability: 'Synchronize', moves: ['Psychic'] }],
    [{ species: 'Cloyster', ability: 'Skill Link', moves: ['Shell Smash'] },
      { species: 'Weavile', ability: 'Pressure', item: 'Heavy-Duty Boots', moves: ['Swords Dance'],
        evs: { atk: 252, spe: 252 }, nature: 'Jolly' }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1'], ['switch 2', ''],
  ], 0, '1,2,3,1');
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Prankster', item: 'Lagging Tail' });
  const { built } = await searchReplay({ ...game, battleDate: '2025-11-01', sets, known: [false, false] },
    null, { opening: 18, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
