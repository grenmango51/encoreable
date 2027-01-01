import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Machamp', item: 'Flame Orb', ability: 'Guts', moves: ['Protect', 'Stone Edge'], nature: 'Adamant', evs: { hp: 252, atk: 252 } }],
    [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Protect', 'Shadow Ball'], evs: { spa: 252, spe: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  assert(game.observed.includes('|-damage|p2a: Gengar|0 fnt'));
  // The guessed item blocks a stronger hit but stays silent
  // until the attacker's ability and investment both change.
  const [ours, theirs] = readOff(game);
  ours[0].ability = 'No Guard';
  theirs[0].item = 'Focus Sash';
  const result = await searchReplay({ ...game, sets: [ours, theirs], known: [false, false], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
