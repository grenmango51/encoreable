import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // With the pads, the helmet is silent and Iron Barbs announces
  // contact. The glove keeps Iron Barbs quiet, but gives the helmet
  // away on the first hit. Both guesses have to change.
  const game = played('gen9nationaldex', [
    [{ species: 'Urshifu-Rapid-Strike', ability: 'Unseen Fist', item: 'Punching Glove', nature: 'Adamant',
      moves: ['Trailblaze', 'Drain Punch', 'Swords Dance'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Slowbro', ability: 'Regenerator', nature: 'Bold', moves: ['Slack Off'], evs: { hp: 252, def: 252 } },
    { species: 'Ferrothorn', ability: 'Iron Barbs', nature: 'Calm', moves: ['Spikes'], evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 3', 'move 1'], ['move 2', 'switch 2']], 0);
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Protective Pads', boxes: readOff(game)[0][0].boxes });
  Object.assign(game.sets[1][0], { item: 'Rocky Helmet', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 9 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
