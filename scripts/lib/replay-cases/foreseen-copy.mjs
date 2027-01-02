import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Flareon', ability: 'Guts', moves: ['Facade', 'Protect'] },
      { species: 'Hypno', ability: 'Forewarn', moves: ['Calm Mind'] }],
    [{ species: 'Ditto', ability: 'Imposter', moves: ['Transform'] }],
  ], ['team 12', 'team 1'], [['switch 2', 'move 2']], 0);
  assert(game.observed.includes('|-activate|p1a: Hypno|ability: Forewarn|Facade|[of] p2a: Ditto'));
  // A move guessed for Flareon is on the other team at the
  // announcement. Ditto's original set may already be known.
  for (const known of [true, false]) {
    const sets = readOff(game);
    if (known) sets[1] = game.sets[1];
    const user = sets[0][0];
    user.moves = ['Protect', 'Facade', 'Flare Blitz'];
    user.boxes.standIns = ['Flare Blitz'];
    const { built } = await searchReplay({ ...game, sets, known: [false, known], maxTrials: 8 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
