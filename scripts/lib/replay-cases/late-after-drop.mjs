import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Meowscarada', ability: 'Overgrow', item: 'Covert Cloak', moves: ['Trick Room'] },
      { species: 'Crabominable', ability: 'Anger Point', moves: ['Protect'] }],
    [{ species: 'Iron Bundle', ability: 'Quark Drive', moves: ['Icy Wind'], evs: { spe: 252 } },
      { species: 'Ursaluna-Bloodmoon', ability: "Mind's Eye", item: 'Life Orb', nature: 'Modest', evs: { spa: 252 }, moves: ['Hyper Voice'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|faint|p1a: Meowscarada'));
  const sets = [readOff(game)[0], game.sets[1]];
  const user = sets[0][0];
  Object.assign(user, game.sets[0][0], { moves: ['Flower Trick'], item: '' });
  user.boxes.standIns = user.moves;
  Object.assign(sets[0][1], game.sets[0][1]);
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
