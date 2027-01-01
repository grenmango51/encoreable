import assert from 'node:assert/strict';

// One heal is paid for by both of those hit. It goes by the sum also where the one it heals has a
// set that is known, and only the maxima of the others are left to find.
export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Sylveon', ability: 'Pixilate', item: 'Shell Bell', moves: ['Hyper Voice', 'Calm Mind'], evs: { hp: 252, spa: 128 } }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Fire Fang'], evs: { hp: 36, spd: 52 } }, { species: 'Blissey', ability: 'Healer', moves: ['Calm Mind'], evs: { hp: 60, spd: 28 } }],
  ], ['team 12', 'team 12'], [['move 2, move 1', 'move 1 1, move 1'], ['move 1, move 1', 'move 1 1, move 1']], 1, '1,2,3,1');
  const heal = game.observed.find(line => line.includes('[from] item: Shell Bell'));
  assert(heal && !heal.includes('|394/394|'));
  const sets = structuredClone(game.sets);
  for (const set of sets[1]) set.evs = { ...set.evs, hp: 252, spd: 0 };
  const { built, work } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
