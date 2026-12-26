import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // One guess avoids the hazard but announces itself after the ability.
  // The simulator checked the right item before either announcement.
  const battle = played('gen9ou', [
    [{ species: 'Cleffa', level: 1, ability: 'Magic Guard', moves: ['Calm Mind'] },
      { species: 'Kingambit', item: 'Heavy-Duty Boots', ability: 'Supreme Overlord', moves: ['Swords Dance'] }],
    [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web', 'Moonblast'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['switch 2', '']], 0);
  const sets = readOff(battle);
  const { built, work } = await searchReplay({ ...battle, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work.rebuilds]));
};
