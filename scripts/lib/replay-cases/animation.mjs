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
  if (!built.report.complete) console.log('OVER LOST', `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);

  // Two earlier hits already match, one with each attacking stat.
  // Let an investment replace the item that made one of them fit.
  const prior = played('gen9ou', [
    [{ species: 'Slowbro-Galar', ability: 'Regenerator', moves: ['Brick Break', 'Shell Side Arm', 'Surf'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Rain Dance'], nature: 'Lax', evs: { hp: 252, def: 168 } }],
  ], ['team 1', 'team 1'], [['move 3', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']], 2, '1,2,3,3');
  const sets = [readOff(prior)[0], prior.sets[1]];
  Object.assign(sets[0][0], { ability: 'Regenerator', item: 'Muscle Band', nature: 'Serious',
    moves: prior.sets[0][0].moves, ivs: { atk: 0 } });
  const result = await searchReplay({ ...prior, sets, known: [false, true], maxTrials: 9 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
}
