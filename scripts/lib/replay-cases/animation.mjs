import assert from 'node:assert/strict';

// The attacker's set is supplied. Both defences can change the
// animation. Only one of the first changes also fits the damage.
export default async function ({ played, readOff, searchReplay }) {
  const game = played('gen9ou', [
    [{ species: 'Slowbro-Galar', ability: 'Regenerator', moves: ['Shell Side Arm'], nature: 'Adamant', evs: { atk: 252, hp: 252 } }],
    [{ species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', moves: ['Rest'], nature: 'Careful', evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  assert(game.observed.some(l => l.endsWith('|[anim] Shell Side Arm Physical')));
  const { built, work } = await searchReplay({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false], maxTrials: 18 });
  assert(built.report.complete, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
}
