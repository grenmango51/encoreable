import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Priority hides the Speed order until both heal. Paying for Speed
  // disturbs the earlier hit, which then needs a new investment.
  const game = played('gen3ou', [
    [{ species: 'Breloom', ability: 'Effect Spore', gender: 'M', item: 'Leftovers', moves: ['Mach Punch'],
      nature: 'Adamant', evs: { hp: 96, atk: 200, def: 68, spe: 144 } }],
    [{ species: 'Heracross', ability: 'Guts', gender: 'M', item: 'Leftovers', moves: ['Brick Break'] }],
  ], ['move 1', 'move 1'], [], 2, '1,2,3,1');
  const [first] = readOff(game);
  first[0].nature = 'Adamant';
  const { built, work } = await searchReplay({ ...game, sets: [first, game.sets[1]], known: [false, true], maxTrials: 15 });
  if (!built.report.complete) console.log('OVER LOST', `${JSON.stringify(built.report.diffs[0])} after ${work.rebuilds} trials`);
};
