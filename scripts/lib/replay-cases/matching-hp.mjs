import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target's healing distinguishes two amounts left on the user
  // by the opening hit. Both printed the same percentage.
  const game = played('gen9ou', [
    [{ species: 'Donphan', ability: 'Sturdy', moves: ['Endeavor', 'Protect'], evs: { atk: 252, def: 16 }, nature: 'Impish' }],
    [{ species: 'Gliscor', ability: 'Poison Heal', moves: ['Poison Jab', 'Toxic', 'Spikes'],
      item: 'Toxic Orb', evs: { hp: 236, def: 208 }, nature: 'Careful' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 3'], ['move 1', 'move 3']], 0, '1,2,3,6');
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null, { opening: 40, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
