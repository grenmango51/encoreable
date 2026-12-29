import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Dudunsparce', ability: 'Serene Grace', moves: ['Rock Slide'], evs: { hp: 252, atk: 252, spe: 6 } },
      { species: 'Cinccino', ability: 'Skill Link', item: 'Choice Scarf', moves: ['After You'], evs: { spe: 252 } }],
    [{ species: 'Iron Jugulis', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Dark Pulse', 'Roar'], evs: { spe: 252 } },
      { species: 'Farigiraf', ability: 'Armor Tail', item: 'Throat Spray', moves: ['Hyper Voice'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1 1, move 1']], 0, '3,2,3,4');
  assert(game.observed.includes('|cant|p2a: Iron Jugulis|flinch'));
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0]);
  // Roar lets After You go first but puts the flinch after Hyper Voice.
  // Cinccino must move before Dark Pulse instead.
  Object.assign(ours[1], game.sets[0][1], { item: '' });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
