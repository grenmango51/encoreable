import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed maximum fits the hit. Even with the right item it
  // rounds the recovery differently, so fit them together.
  const game = played('gen9ou', [
    [{ species: 'Meganium', gender: 'F', ability: 'Overgrow', item: 'Big Root', nature: 'Calm',
      moves: ['Ingrain'], evs: { hp: 192, spd: 192 } }],
    [{ species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang'], evs: { hp: 160 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,31325');
  for (const set of game.sets.flat()) set.level = 100;
  const holder = game.sets[0][0];
  Object.assign(holder, { item: '', boxes: { item: 'assumed' } });
  holder.evs.hp = 16;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
