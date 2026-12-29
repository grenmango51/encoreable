import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both guesses preserve the order until the slower attacker
  // needs a different item for its hit. Removing the other guess
  // gives the faster target room to match the damage as well.
  const game = played('gen9ou', [
    [{ species: 'Terrakion', ability: 'Justified', nature: 'Jolly', moves: ['Swords Dance'],
      evs: { hp: 76, atk: 4, spe: 252 } }],
    [{ species: 'Entei', ability: 'Pressure', nature: 'Adamant', item: 'Choice Band',
      moves: ['Stomping Tantrum'], evs: { hp: 252, atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,1');
  for (const set of game.sets.flat()) Object.assign(set, { level: 100, item: 'Iron Ball', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
