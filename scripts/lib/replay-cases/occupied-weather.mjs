import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Rain ends on time, but an empty slot makes the first hit too
  // strong. The later suppression would reveal an Ability Shield.
  const game = played('gen9doublesou', [
    [{ species: 'Pelipper', ability: 'Drizzle', item: 'Heavy-Duty Boots', moves: ['Acrobatics', 'Roost'], evs: { hp: 252, spa: 252, spe: 6 } },
      { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
      { species: 'Slowpoke', ability: 'Regenerator', moves: ['Amnesia'] },
      { species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Stockpile'] }],
  ], ['team 12', 'team 123'], [
    ['move 1 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 1, switch 3'],
    ...Array(3).fill(['move 2, move 1', 'move 1, move 1']),
  ], 0, '1,2,3,6');
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0], { item: 'Damp Rock' });
  Object.assign(ours[1], game.sets[0][1]);
  const { built } = await searchReplay({ ...game, battleDate: null, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
