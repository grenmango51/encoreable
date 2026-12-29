import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed item permits the three observed hits, but insists
  // on a fourth. Without it the second HP mark needs a different roll.
  const game = played('gen9ou', [
    [{ species: 'Kyurem', ability: 'Pressure', moves: ['Icicle Spear'], evs: { atk: 252, spe: 252 } }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'], evs: { hp: 160, def: 160 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '40,41,42,43');
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], game.sets[0][0], { item: 'Loaded Dice' });
  assert(game.observed.includes('|-hitcount|p2a: Toxapex|3'));
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
