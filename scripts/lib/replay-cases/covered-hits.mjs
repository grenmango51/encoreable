import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Hitmonlee', ability: 'Unburden', item: 'Normal Gem', moves: ['Fake Out', 'Poison Jab'], evs: { atk: 252 } }],
    [{ species: 'Dragonite', ability: 'Multiscale', item: 'Covert Cloak', moves: ['Tailwind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  // Inner Focus prevents the flinch but cannot fit both losses.
  // Fitting them with Multiscale needs an item to keep the first turn.
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Unburden', ivs: { atk: 0 } });
  Object.assign(sets[1][0], { ability: 'Inner Focus', item: '' });
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 72, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
