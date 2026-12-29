import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Infernape needs to pass Ursaluna on turn two, while Weavile
  // still has to go before Infernape on turn one. Both switch moves.
  const game = played('gen9doublesou', [
    [{ species: 'Weavile', ability: 'Pickpocket', moves: ['Swords Dance', 'Protect'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Infernape', ability: 'Blaze', moves: ['Swords Dance', 'Bulk Up'], nature: 'Jolly', evs: { spe: 252 } }],
    [{ species: 'Ursaluna', ability: 'Guts', moves: ['Protect', 'Swords Dance'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Slowpoke', ability: 'Regenerator', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'move 2, move 1']], 0, '1,2,3,2');
  const [ours] = readOff(game);
  for (const [i, set] of ours.entries()) {
    const { moves, ability, nature } = game.sets[0][i];
    Object.assign(set, { moves, ability, nature, item: 'Iron Ball' });
  }
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
