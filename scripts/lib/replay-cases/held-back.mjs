import assert from 'node:assert/strict';

// Nothing that could be hidden makes the first move hit harder than the guess did. It falls short because the second, which
// the guessed ability makes stronger, leaves no room for more Attack. So the ability shows at that one.
export default async ({ played, readOff, searchReplay, spare, bench }) => {
  const game = played('gen9championsbssregmd', [
    [{ species: 'Talonflame', ability: 'Gale Wings', item: 'Leftovers', moves: ['Protect', 'Feather Dance'], evs: { hp: 32 } }, spare, ...bench],
    [{ species: 'Scizor', ability: 'Light Metal', item: 'Life Orb', moves: ['U-turn', 'Bullet Punch'], nature: 'Adamant', evs: { hp: 32, atk: 32 } }, spare, ...bench],
  ], ['team 123', 'team 123'], [['switch 2', 'move 1'], ['', 'switch 2'], ['switch 2', 'switch 2'], ['move 2', 'move 2'], ['move 2', 'move 2']], 1);
  const sets = readOff(game);
  sets[0] = game.sets[0];
  sets[1][0].ability = 'Technician';
  const { built, work } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 12 });
  assert(built.report.complete && work.rebuilds <= 6, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
