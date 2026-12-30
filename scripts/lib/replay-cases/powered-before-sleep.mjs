import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The foe must have chosen a slower move on the turn it fell
  // asleep, then a faster one while still asleep and upon waking.
  const game = played('gen9nationaldex', [
    [{ species: 'Xurkitree', ability: 'Beast Boost', item: 'Psychium Z', moves: ['Hypnosis', 'Tail Glow'],
      nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Illumise', ability: 'Prankster', moves: ['U-turn', 'Encore', 'Thunder Wave'] }],
  ], ['team 1', 'team 1'], [['move 1 zmove', 'move 1'], ['move 2', 'move 3'], ['move 2', 'move 2']], 0, '1,2,3,1');
  assert.equal(game.observed.filter(l => l === '|cant|p2a: Illumise|slp').length, 2);
  assert(game.observed.includes('|-start|p1a: Xurkitree|Encore'));
  const sets = readOff(game), user = sets[1][0];
  Object.assign(user, { moves: ['Encore', 'Thunder Wave', 'Tailwind', 'Light Screen'], ability: 'Prankster' });
  user.boxes.standIns = user.moves.slice(1);
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
