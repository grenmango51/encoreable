import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Medicham', ability: 'Pure Power', evs: { hp: 252, atk: 252 }, moves: ['Fake Out'] },
      { species: 'Mew', ability: 'Synchronize', item: 'Covert Cloak', moves: ['Calm Mind'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Rock Tomb'] },
      { species: 'Volcarona', ability: 'Swarm', nature: 'Timid', evs: { spe: 252, hp: 252 }, moves: ['Quiver Dance'] }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1 2, move 1']], 0);
  // The missing drop needs the cloak. Once the drop is gone the
  // guessed move puts the flinch behind Calm Mind instead of before it.
  assert(game.observed.includes('|cant|p2b: Volcarona|flinch'));
  const [ours, theirs] = readOff(game);
  Object.assign(game.sets[0][1], { item: '', boxes: ours[1].boxes });
  Object.assign(game.sets[1][1], { moves: ['Whirlwind'], boxes: theirs[1].boxes });
  game.sets[1][1].boxes.standIns = ['Whirlwind'];
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
