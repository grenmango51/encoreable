import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Swampert', ability: 'Torrent', nature: 'Jolly', evs: { spe: 252 }, moves: ['Stealth Rock', 'Ice Punch'] }],
    [{ species: 'Staraptor', ability: 'Intimidate', nature: 'Relaxed', ivs: { spe: 0 }, moves: ['Agility'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) {
    const { ability, nature, ivs, evs, moves } = game.sets[s][0];
    Object.assign(team[0], { ability, nature, ivs, evs, moves, item: 'Choice Scarf' });
  }
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
