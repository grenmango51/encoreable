import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Walking Wake', ability: 'Protosynthesis', nature: 'Timid', evs: { spa: 252 }, moves: ['Hydro Steam'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Protect', 'Iron Defense'] },
      { species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', item: 'Assault Vest', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Fake Out'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 123', 'team 12'], [['move 1 1, move 1', 'move 1 2, move 1'], ['switch 3, move 2', 'move 1 2, move 1']], 0);
  // An umbrella can fit the hit but reactivates the departing ability.
  // Removing it requires a different item on the earlier target.
  const end = game.observed.indexOf('|-end|p1a: Walking Wake|Protosynthesis|[silent]');
  assert(end > 0);
  assert.match(game.observed[end + 1], /^\|switch\|p1a: Dragonite\|/);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { moves, ability } = game.sets[s][i];
    Object.assign(set, { moves, ability, item: '' });
  }
  sets[0][0].item = 'Utility Umbrella';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 9 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
