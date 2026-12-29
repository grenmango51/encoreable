import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both guesses preserve the order until the slower attacker
  // needs a different item for its hit. Removing the other guess
  // gives the faster target room to match the damage as well.
  const play = (target, move, seed) => played('gen9ou', [
    [{ species: 'Terrakion', ability: 'Justified', moves: ['Swords Dance'], ...target }],
    [{ species: 'Entei', ability: 'Pressure', nature: 'Adamant', item: 'Choice Band',
      moves: [move], evs: { hp: 252, atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, seed);
  const guesses = game => {
    for (const set of game.sets.flat()) Object.assign(set, { level: 100, item: 'Iron Ball', boxes: { item: 'assumed' } });
    return { ...game, known: [false, false] };
  };
  const hit = play({ nature: 'Jolly', evs: { hp: 76, atk: 4, spe: 252 } }, 'Stomping Tantrum', '1,2,3,1');
  const { built } = await searchReplay({ ...guesses(hit), maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // The other search starts by changing the stats. At their limit
  // it needs the same two item changes to explain the knockout.
  const ko = play({ nature: 'Hasty', ivs: { hp: 0, def: 0 }, evs: { hp: 0, atk: 4, spe: 252 } }, 'Bulldoze', '1,2,3,6');
  const first = await searchReplay(guesses(ko), null, { opening: 10, pause: true });
  assert(first.built.report.complete, JSON.stringify(first.built.report.diffs[0]));
};
