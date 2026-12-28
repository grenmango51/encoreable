import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect', 'Calm Mind'], evs: { spe: 252 }, nature: 'Timid' },
      { species: 'Azumarill', ability: 'Huge Power', moves: ['Belly Drum', 'Protect'] }],
    [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Protect'] },
      { species: 'Regigigas', ability: 'Slow Start', moves: ['Substitute'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'switch 3, move 1']], 0);
  const at = game.observed.findIndex(l => l.includes('[from] ability: Hospitality'));
  assert(game.observed[at + 1].endsWith('|ability: Slow Start'));
  game.sets[0][0].evs = {};
  game.sets[0][0].nature = 'Bold';
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
