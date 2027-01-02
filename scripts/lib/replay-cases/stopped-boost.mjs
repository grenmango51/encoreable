import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A late guess explains who moved first. The ordinary choice only
  // fits in the middle with both the item and a lower Speed IV.
  const game = played('gen9doublesou', [
    [{ species: 'Magnezone', ability: 'Sturdy', item: 'Choice Scarf', nature: 'Timid', evs: { spe: 252 }, moves: ['Iron Defense'] },
      { species: 'Girafarig', ability: 'Inner Focus', ivs: { spe: 0 }, moves: ['Agility'] }],
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Spore', 'Protect'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1'], ['move 1, move 1', 'move 2, move 1']], 0);
  const [ours] = readOff(game);
  ours.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  ours[0].item = '';
  Object.assign(ours[1], { ivs: {}, moves: ['Agility', 'Trick Room'] });
  ours[1].boxes.standIns = ['Trick Room'];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 7 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
