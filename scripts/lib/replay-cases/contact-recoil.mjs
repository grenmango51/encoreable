import assert from 'node:assert/strict';

export default async ({ played, parting, searchReplay }) => {
  // The target can faint or survive. Its HP affects the recoil in
  // both cases, even with a separate loss on the user in between.
  for (const [species, ability, move] of [['Breloom', 'Technician', 'Swords Dance'], ['Corviknight', 'Pressure', 'Bulk Up']]) {
    const game = played('gen9ou', [
      [{ species: 'Staraptor', ability: 'Reckless', nature: 'Adamant', moves: ['Brave Bird'], evs: { hp: 252, atk: 252 } }],
      [{ species, ability, item: 'Rocky Helmet', moves: [move], evs: { hp: 64, atk: 252 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[1][0].evs.hp = 252;
    const pin = { id: 'p1:0', evs: game.sets[0][0].evs };
    const trial = await parting({ ...game, pin, known: [false, false] });
    assert.match(trial.expected, /Staraptor.*\[from\] Recoil/);
    const { built, work } = await searchReplay({ ...game, pin, known: [false, false] });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= 2, String(work.rebuilds));
  }
};
