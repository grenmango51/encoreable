import assert from 'node:assert/strict';

export default async ({ played, searchReplay, bench, spare }) => {
  // The hit can fit either ability. Refit it when the following
  // loss disagrees at every tried maximum. In the last game the
  // guessed ability works once the maximum changes.
  for (const [seed, ability, guess, hp, def, atk, start = hp] of [
    [23206, 'Levitate', 'Heatproof', 144, 28, 228],
    [25306, 'Heatproof', 'Levitate', 144, 28, 228],
    [24235, 'Heatproof', 'Heatproof', 188, 96, 168, 16],
  ]) {
    const game = played('gen9ou', [
      [{ species: 'Bronzong', nature: 'Bold', ability, moves: ['Protect', 'Trick Room'],
        item: 'Flame Orb', evs: { hp, def } }],
      [{ species: 'Incineroar', gender: 'M', nature: 'Adamant', ability: 'Blaze',
        moves: ['Swords Dance', 'Darkest Lariat'], item: 'Sitrus Berry', evs: { hp: 252, atk } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[0][0], { ability: guess, boxes: { ability: 'assumed' }, evs: { hp: start, def } });
    const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 6, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
  // The loss can also precede the first hit.
  const game = played('gen9championsou', [
    [{ species: 'Sinistcha', nature: 'Bold', ability: 'Heatproof', moves: ['Calm Mind', 'Trick Room'],
      evs: { hp: 1 } }, ...bench, spare],
    [{ species: 'Gardevoir', gender: 'F', nature: 'Modest', ability: 'Synchronize',
      moves: ['Will-O-Wisp', 'Psychic'], evs: { hp: 20, spa: 1 } }, ...bench, spare],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,27101');
  for (const set of game.sets.flat()) set.level = 50;
  Object.assign(game.sets[0][0], { ability: 'Hospitality', boxes: { ability: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 6, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
