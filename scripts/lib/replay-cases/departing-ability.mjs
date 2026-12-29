import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The faster switch reveals a second fault: the guessed ability
  // would have cured the status that made its holder slower.
  const bench = { species: 'Cloyster', ability: 'Skill Link', moves: ['Shell Smash'] };
  const game = played('gen9ou', [
    [{ species: 'Blissey', ability: 'Serene Grace', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Calm Mind'] }, bench],
    [{ species: 'Slowking-Galar', ability: 'Regenerator', moves: ['Thunder Wave'] }, bench],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'switch 2']], 0);
  assert(game.observed.includes('|-status|p1a: Blissey|par'));
  Object.assign(game.sets[0][0], { nature: '', evs: { hp: 252 }, ability: 'Natural Cure', boxes: { ability: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
