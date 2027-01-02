import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Spiritomb', ability: 'Pressure', item: 'Leftovers', nature: 'Brave', ivs: { spe: 0 }, moves: ['Protect'] },
      { species: 'Scrafty', ability: 'Shed Skin', moves: ['Protect'] }],
    [{ species: 'Torkoal', ability: 'Drought', evs: { spe: 252 }, moves: ['Protect'] },
      { species: 'Typhlosion-Hisui', ability: 'Blaze', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-weather|SunnyDay|[from] ability: Drought|[of] p2a: Torkoal'));
  const sets = readOff(game);
  Object.assign(sets[0][0], { item: 'Leftovers', nature: 'Serious', ivs: { spe: 31 }, evs: { hp: 252 } });
  sets[1][0].evs = { hp: 252 };
  sets[0][1].ability = 'Intimidate';
  sets[1][1].ability = 'Frisk';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 20 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
