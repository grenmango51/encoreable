import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Priority hides the first turn's Speed order. The guessed Iron Ball
  // has to go on turn two, but a Life Orb spoils the earlier Shadow Ball.
  const mon = (species, ability, moves) => ({ species, ability, moves });
  const game = played('gen9doublesou', [
    [mon('Arcanine', 'Flash Fire', ['Extreme Speed', 'Howl']), mon('Slowking', 'Regenerator', ['Calm Mind'])],
    [{ ...mon('Dragapult', 'Infiltrator', ['Shadow Ball', 'Dragon Dance']), nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } },
      mon('Torkoal', 'White Smoke', ['Protect', 'Iron Defense'])],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 2, move 1'], ['move 2, move 1', 'move 2, move 2']], 1);
  Object.assign(game.sets[1][0], { item: 'Iron Ball', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, battleDate: '2025-01-19', known: [true, false], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
