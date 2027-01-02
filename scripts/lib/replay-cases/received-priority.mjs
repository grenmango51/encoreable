import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Skill Swap'] },
      { species: 'Pincurchin', level: 20, ability: 'Electric Surge', moves: ['Toxic Spikes', 'Spark'] }],
    [{ species: 'Armarouge', ability: 'Flash Fire', moves: ['Psychic'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 2 1', 'move 1 2, move 1']], 0);
  // Only after Skill Swap would the guessed status move go first.
  assert(game.observed.includes('|faint|p1b: Pincurchin'));
  const [ours] = readOff(game);
  ours[0] = game.sets[0][0];
  Object.assign(ours[1], game.sets[0][1], { moves: ['Toxic Spikes'] });

  const { built, sets } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(sets[0][1].moves.includes('Toxic Spikes'));
};
