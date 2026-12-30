import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed lock forces the right move but the wrong damage.
  const game = played('gen9nationaldex', [
    [{ species: 'Overqwil', item: 'Black Sludge', ability: 'Intimidate', moves: ['Taunt', 'Spikes'],
      nature: 'Impish', evs: { hp: 252, def: 252 } }],
    [{ species: 'Dragonite', item: 'Choice Scarf', ability: 'Multiscale', moves: ['Dragon Dance', 'Fly'],
      nature: 'Timid', evs: { spe: 252 }, ivs: { atk: 0 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,1');
  assert(game.observed.includes('|move|p2a: Dragonite|Struggle|p1a: Overqwil'));
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[1][0], { item: 'Choice Band', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
