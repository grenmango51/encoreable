import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The clause first compares both teams after 100 turns.
  // Only the benched member of the hidden team can explain the tie.
  const turns = Array.from({ length: 100 }, (_, i) => [
    i < 2 ? 'move ' + (i + 2) : i % 9 === 1 ? 'move 1' : 'move 4',
    i === 0 ? 'move 1' : i < 54 ? 'move 2' : 'move 3',
  ]);
  const game = played('gen9nationaldex', [
    [{ species: 'Slowbro', ability: 'Regenerator', item: 'Leppa Berry', evs: { spe: 252 },
      moves: ['Recycle', 'Block', 'Heal Pulse', 'Slack Off'] }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Belly Drum', 'Defense Curl', 'Harden'] },
      { species: 'Gardevoir', ability: 'Synchronize', item: 'Leppa Berry', moves: ['Recycle'] }],
  ], ['team 1', 'team 12'], turns, 0);
  assert(game.observed.includes('|tie'));
  const sets = [game.sets[0], readOff(game)[1]];
  sets[1][0].item = '';
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 4, maxProbes: 24 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
