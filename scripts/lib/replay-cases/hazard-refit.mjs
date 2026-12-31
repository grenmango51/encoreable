import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Magic Guard hides the hazard but misses the last hit. With
  // Unaware and Boots the switch agrees again, but Flamethrower
  // now needs a different spread against the boosted target.
  const game = played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'], evs: { hp: 252, def: 252 } },
    { species: 'Clefable', ability: 'Unaware', item: 'Heavy-Duty Boots', nature: 'Calm',
      moves: ['Wish', 'Flamethrower'], evs: { hp: 252, spa: 4, spd: 68 } }],
    [{ species: 'Bronzong', ability: 'Levitate', nature: 'Sassy', moves: ['Calm Mind', 'Psychic', 'Stealth Rock'],
      evs: { hp: 252, spa: 4, spd: 44 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 3'], ['switch 2', 'move 1'], ['move 2', 'move 1'],
    ['move 1', 'move 2']], 0, '1,2,3,161');
  Object.assign(game.sets[0][1], { ability: 'Magic Guard', item: '', nature: undefined,
    boxes: { ability: 'assumed', item: 'assumed', assumedItems: ['Heavy-Duty Boots'] } });
  game.sets[1][0].nature = undefined;
  const { built } = await searchReplay({ ...game, battleDate: '2026-03-16', known: [false, false], budgetScale: 0.02 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
