import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Indeedee-F', ability: 'Own Tempo', item: 'Covert Cloak', moves: ['Reflect'], nature: 'Timid', evs: { hp: 252, spe: 252 } },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Protect'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Icy Wind'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], game.sets[0][0], { item: 'Choice Scarf', nature: 'Serious' });
  Object.assign(sets[0][1], game.sets[0][1]);
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
