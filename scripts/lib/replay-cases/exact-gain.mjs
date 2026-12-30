import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The player's exact HP after the first hit fixes the amount of
  // a later heal, even when the simulator turns it into damage.
  const check = async (format, teams, seed, atk) => {
    const game = played(format, teams, ['team 1', 'team 1'], [['move 1', 'move 1']], 2, seed);
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[0][0].ivs = { atk: 31 };
    if (atk !== undefined) game.sets[0][0].evs.atk = atk;
    const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check('gen9ou', [
    [{ species: 'Tentacruel', ability: 'Liquid Ooze', nature: 'Timid',
      evs: { spe: 252, atk: 244 }, moves: ['Icy Wind'] }],
    [{ species: 'Arboliva', ability: 'Seed Sower', evs: { hp: 216 }, moves: ['Strength Sap'] }],
  ], '1,2,3,15', 112);
  await check('gen9nationaldex', [
    [{ species: 'Enamorus', nature: 'Timid', ability: 'Contrary', moves: ['Moonblast'],
      ivs: { atk: 15 }, evs: { spa: 252, spe: 252, spd: 4 } }],
    [{ species: 'Sinistcha', nature: 'Bold', ability: 'Heatproof', item: 'Leftovers',
      moves: ['Strength Sap'], evs: { hp: 168, def: 252, spd: 4 } }],
  ], '5,2,3,19');
};
