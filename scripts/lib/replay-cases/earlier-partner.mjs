import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Excadrill', ability: 'Sand Force', moves: ['Brick Break'], evs: { atk: 252 } },
      { species: 'Gardevoir', ability: 'Synchronize', moves: ['Calm Mind'], evs: { spe: 252 } }],
    [{ species: 'Goodra', ability: 'Sap Sipper', moves: ['Rain Dance', 'Sunny Day'], ivs: { def: 0 } },
      { species: 'Clefairy', ability: 'Friend Guard', moves: ['Calm Mind'] },
      { species: 'Raichu', ability: 'Static', moves: ['Nasty Plot'] }],
  ], ['team 12', 'team 123'], [
    ['move 1 1, move 1', 'move 1, move 1'],
    ['move 1 1, move 1', 'move 2, switch 3'],
  ], 1, '1,2,3,1');

  // Extra Defence can stand in for Friend Guard until Clefairy leaves.
  // Restoring the ability now requires refitting the first hit.
  const [, hidden] = readOff(game);
  hidden.forEach((set, i) => Object.assign(set, game.sets[1][i]));
  hidden[0].ivs = {};
  hidden[1].ability = 'Magic Guard';
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], hidden], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
