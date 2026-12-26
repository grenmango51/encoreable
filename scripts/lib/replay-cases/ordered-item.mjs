import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Priority hides the order until the heals. Neither a different
  // item nor more Speed is enough by itself. Together they put the
  // heals in order but leave less to spend on the earlier hits.
  const game = played('gen9ou', [
    [{ species: 'Torkoal', ability: 'White Smoke', item: 'Choice Scarf', nature: 'Mild',
      evs: { hp: 124, def: 64, spa: 144, spe: 176 }, moves: ['Clear Smog'] }],
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Miracle Seed', nature: 'Brave',
      evs: { hp: 252, atk: 4 }, ivs: { spe: 15 }, moves: ['Fake Out', 'Grassy Glide'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  const [first] = readOff(game);
  Object.assign(first[0], { item: '', ability: 'White Smoke', nature: 'Mild' });
  const { built, work } = await searchReplay({ ...game, sets: [first, game.sets[1]], known: [false, true], maxTrials: 16 });
  if (!built.report.complete) console.log('OVER LOST', `${JSON.stringify(built.report.diffs[0])} after ${work.rebuilds} trials`);
};
