import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The replacement that was poisoned before the other took damage
  // still needs to be first after changing its best stat.
  const game = played('gen9ou', [
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes', 'Explosion'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy',
        moves: ['Ice Punch'], evs: { atk: 252, spe: 252 } }],
    [{ species: 'Glimmet', level: 10, ability: 'Toxic Debris', moves: ['Toxic Spikes', 'Protect'] },
      { species: 'Serperior', ability: 'Contrary', moves: ['Leaf Storm'], evs: { hp: 4, spa: 252 } }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2']], 0);
  assert(game.observed.some(l => l.endsWith('|quarkdriveatk')), game.observed.join('\n'));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) team[0] = game.sets[s][0];
  const { built } = await searchReplay({ ...game, sets, battleDate: '2025-11-08', known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
