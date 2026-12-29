import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A different ability can fit the first damage roll but leave
  // the attacker's own item silent. Refit the hit without it.
  const game = played('gen9nationaldex', [
    [{ species: 'Kingler', ability: 'Shell Armor', item: 'Life Orb', nature: 'Adamant',
      moves: ['Body Slam'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Snorlax', ability: 'Immunity', gender: 'F', moves: ['Protect', 'Amnesia'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2']], 0);
  assert(game.observed.some(l => l.endsWith('|[from] item: Life Orb')));
  Object.assign(game.sets[0][0], { level: 100, nature: '', evs: { hp: 252, atk: 0 },
    ability: 'Sheer Force', boxes: { ability: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
