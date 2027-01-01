import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The starting guesses fit both hits only with the wrong boost.
  // Restoring Attack leaves the second hit short at the guessed Speed.
  const game = played('gen9nationaldex@@@!terastalclause', [
    [{ species: 'Stakataka', ability: 'Beast Boost', item: 'Life Orb', nature: 'Lonely', evs: { hp: 56, atk: 220 },
      ivs: { def: 5, spe: 0 }, moves: ['Heat Crash', 'Gyro Ball'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', item: 'Rocky Helmet', teraType: 'Steel', nature: 'Impish',
      evs: { hp: 236, atk: 72, def: 196, spe: 4 }, moves: ['Swords Dance'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1 terastallize'], ['move 2', 'move 1']], 0, '1,2,3,10');
  assert(game.observed.includes('|-boost|p1a: Stakataka|atk|1'));
  const sets = readOff(game);
  const { built } = await searchReplay({ ...game, sets, known: [false, false], battleDate: '2024-04-10' },
    null, { opening: 18, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
