import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Two consecutive strikes leave Terrakion showing 18%. Changing
  // its maximum alone can spoil the previous turn's heavy hit.
  const spare = (species, ability) => ({ species, ability, moves: ['Protect'] });
  const game = played('gen9doublesou', [
    [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Timid',
      moves: ['Tailwind', 'Beat Up'], evs: { hp: 252, spe: 252 }, ivs: { atk: 10 } },
    { species: 'Terrakion', ability: 'Justified', nature: 'Jolly', moves: ['Swords Dance'], evs: { atk: 252, spe: 252 } },
    spare('Gholdengo', 'Good as Gold'), spare('Farigiraf', 'Armor Tail'),
    spare('Regidrago', "Dragon's Maw"), spare('Volcanion', 'Water Absorb')],
    [{ species: 'Entei', ability: 'Pressure', item: 'Expert Belt', nature: 'Adamant',
      moves: ['Stomping Tantrum', 'Protect'], evs: { hp: 252, atk: 252 } }, spare('Oranguru', 'Telepathy')],
  ], ['team 124536', 'team 12'], [['move 1, move 1', 'move 1 2, move 1'],
    ['move 2 -2, move 1', 'move 2, move 1']], 0, '1,2,3,101');
  for (const set of game.sets.flat()) set.level = 100;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
