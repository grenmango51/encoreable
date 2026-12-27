import assert from 'node:assert/strict';

// Regice moves first but Swampert heals before the poison tick.
// To fit that tie use the Speed IV the validator gave Regice.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Regice', ability: 'Clear Body', nature: 'Quiet', item: 'Leftovers',
      moves: ['Ice Beam', 'Hidden Power Fire'], evs: { hp: 240, def: 6, spa: 252 } }],
    [{ species: 'Swampert', ability: 'Torrent', nature: 'Relaxed', item: 'Leftovers',
      moves: ['Toxic'], evs: { hp: 248, def: 212, spd: 6, spe: 40 }, ivs: { spe: 0 } }],
  ], ['move 1', 'move 1'], [], -1, '2,2,3,4');
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) {
    const { nature, moves, item } = game.sets[s][0];
    Object.assign(team[0], { nature, moves, item });
  }
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 20 });
  assert(built.report.complete);
};
