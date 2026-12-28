import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@!speedpassclause', [
    [{ species: 'Ninjask', ability: 'Speed Boost', moves: ['Protect', 'Baton Pass'] },
      { species: 'Charizard', gender: 'M', ability: 'Blaze', moves: ['Sunny Day'], evs: { spe: 252 }, ivs: { hp: 30 }, item: 'Leftovers' }],
    [{ species: 'Dusclops', gender: 'M', ability: 'Pressure', moves: ['Curse', 'Pain Split', 'Seismic Toss'], item: 'Leftovers' }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['switch 2', ''], ['move 1', 'move 3']], 0);
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0]);
  Object.assign(ours[1], game.sets[0][1], { moves: ['Sunny Day', 'Hidden Power Grass'], ivs: undefined });
  ours[1].boxes.standIns = ['Hidden Power Grass'];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
