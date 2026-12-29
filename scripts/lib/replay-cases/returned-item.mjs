import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed item and HP make the drain look right. When the
  // same pair give HP back the other way, Tropius gets too much.
  const game = played('gen9ou', [
    [{ species: 'Tropius', ability: 'Harvest', nature: 'Bold', moves: ['Leech Seed', 'Growth'],
      evs: { hp: 252, def: 252, spe: 6 }, ivs: { def: 12 } }],
    [{ species: 'Poliwrath', ability: 'Water Absorb', nature: 'Brave', moves: ['Substitute', 'Drain Punch'],
      evs: { atk: 252, spe: 6 }, ivs: { hp: 15, spe: 0 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,2');
  Object.assign(game.sets[0][0], { level: 100, ivs: { hp: 0 } });
  Object.assign(game.sets[1][0], { level: 100, item: 'Big Root', boxes: { item: 'assumed' }, ivs: { hp: 30, spe: 0 } });
  const { built, work } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 2, String(work.rebuilds));
};
