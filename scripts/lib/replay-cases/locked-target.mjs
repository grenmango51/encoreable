import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The first two hits land on the redirector. Only the third
  // shows which slot was chosen before the user was locked in.
  const game = played('gen9doublesou', [
    [{ species: 'Clefairy', ability: 'Friend Guard', moves: ['Follow Me', 'Calm Mind'] },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Minior', ability: 'Shields Down', moves: ['Rollout'] },
     { species: 'Registeel', ability: 'Clear Body', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1 2, move 1'],
    ['move 1, move 1', 'move 1, move 1'],
    ['move 2, move 1', 'move 1, move 1'],
  ], 0);
  assert(game.observed.includes('|move|p2a: Minior|Rollout|p1b: Slowbro|[from] lockedmove'));
  const { built, work } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
