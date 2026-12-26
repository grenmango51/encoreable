import assert from 'node:assert/strict';

// The miss rolls a critical hit in a silent damage calculation.
// The only line giving the result is the user's loss of HP.
export default async ({ played, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Hitmonlee', ability: 'Limber', item: 'Choice Band', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['High Jump Kick'] }],
    [{ species: 'Skarmory', ability: 'Keen Eye', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Spikes'] }],
  ], ['move 1', 'move 1'], [], 0, '606,2,3,4');
  assert(game.observed.includes('|-damage|p1a: Hitmonlee|41/100'));
  assert(!game.observed.some(l => l.startsWith('|-crit|')));
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
