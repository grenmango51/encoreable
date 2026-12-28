import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Ditto', ability: 'Limber', moves: ['Transform'] }],
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Splash'] },
      { species: 'Swampert', ability: 'Torrent', moves: ['Curse', 'Protect'] }],
  ], ['move 1', 'move 1'], [['move 1', 'switch 2'], ...Array(4).fill(['move 1', 'move 1']), ['move 1', 'move 2']], 0);
  assert(game.observed.some(l => l.includes('|Struggle|')));
  const sets = readOff(game), copied = sets[1][0];
  // A move guessed for the departed opponent keeps the transformed
  // user from exhausting its copied moves.
  copied.moves = ['Splash', 'Tackle'];
  copied.boxes.standIns = ['Tackle'];
  sets[0] = game.sets[0];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
