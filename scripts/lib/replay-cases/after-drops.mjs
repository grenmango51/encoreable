import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Galvantula', ability: 'Compound Eyes', moves: ['Electroweb'], evs: { spe: 252, spa: 252 } },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
    [{ species: 'Slither Wing', ability: 'Protosynthesis', item: 'Covert Cloak', moves: ['Bulk Up'], evs: { hp: 252, atk: 252 } },
     { species: 'Blaziken', ability: 'Blaze', item: 'Covert Cloak', moves: ['Coaching'], evs: { hp: 252, spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 -1']], 0);
  const [, team] = readOff(game);
  team.forEach((s, i) => Object.assign(s, game.sets[1][i], { item: '' }));
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], team], known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
