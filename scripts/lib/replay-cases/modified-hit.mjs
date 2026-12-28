import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed protection can fit the first HP line but announces
  // contact. A different item also changes that hit's power.
  const game = played('gen9nationaldex', [
    [{ species: 'Urshifu-Rapid-Strike', ability: 'Unseen Fist', item: 'Punching Glove',
      nature: 'Jolly', evs: { atk: 76, spe: 252 }, moves: ['Surging Strikes'] }],
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', nature: 'Relaxed',
      evs: { hp: 252, def: 252 }, moves: ['Spikes'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const sets = readOff(game);
  sets[1] = game.sets[1];
  sets[0][0].item = 'Protective Pads';
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 24 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
