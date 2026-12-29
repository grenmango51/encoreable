import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A known Ditto checks the move slots it copied from an unknown opponent.
  const copied = played('gen9ou', [
    [{ species: 'Ambipom', ability: 'Technician', item: 'Sitrus Berry', moves: ['Fake Out', 'Last Resort'] }],
    [{ species: 'Ditto', ability: 'Imposter', moves: ['Transform'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 2']], 0, '3,4,5,6');
  assert(copied.observed.includes('|move|p2a: Ditto|Last Resort|p1a: Ambipom'));

  // The caller can need the called move in its own set even though the
  // reader was right to leave it out of the list of chosen moves.
  const called = played('gen9ou', [
    [{ species: 'Chansey', ability: 'Natural Cure', moves: ['Metronome', 'Last Resort'] }],
    [{ species: 'Slowpoke', level: 1, ability: 'Oblivious', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '571,1713,3997,6281');
  assert(called.observed.includes('|move|p1a: Chansey|Last Resort|p2a: Slowpoke|[from] move: Metronome'));
  assert.deepEqual(readOff(called)[0][0].boxes.shownMoves, ['Metronome']);

  for (const game of [copied, called]) {
    const sets = [readOff(game)[0], game.sets[1]];
    const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 32 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
