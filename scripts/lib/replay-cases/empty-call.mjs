import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Sleep Talk'] }],
    [{ species: 'Paras', ability: 'Effect Spore', moves: ['Spore'] }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|move|p1a: Zapdos|Sleep Talk||[still]'));
  const [ours] = readOff(game);
  assert(ours[0].boxes.standIns.length);
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
