import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Slowbro-Galar', ability: 'Regenerator', item: 'Quick Claw', moves: ['Shell Side Arm'],
      nature: 'Bold', evs: { hp: 48, def: 204, spa: 116 }, ivs: { atk: 0 } }],
    [{ species: 'Hoopa-Unbound', ability: 'Magician', item: 'Choice Scarf', moves: ['Knock Off'],
      nature: 'Adamant', evs: { hp: 192, atk: 102, def: 200, spe: 16 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.endsWith('|[anim] Shell Side Arm Special')));
  const sets = readOff(game);
  for (const [s, [set]] of sets.entries()) {
    const { ability, item, moves } = game.sets[s][0];
    Object.assign(set, { ability, item, moves, nature: '' });
  }
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 24 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
