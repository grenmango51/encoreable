import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = hp => played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Calm Mind', 'Giga Drain'], item: 'Leftovers', evs: { hp } }],
    [{ species: 'Starmie', ability: 'Natural Cure', moves: ['Ice Beam', 'Recover'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 2);
  const game = match(220);
  const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
  const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true] });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  // The target's exact loss leaves just one amount for Showdown
  // to work from. The recovery rules out the lower investment.
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  for (const hp of [100, 220, 248]) {
    const other = match(hp), set = other.sets[0][0];
    if (hp === 100) assert.notDeepEqual(visible(other), visible(game));
    else assert.deepEqual(visible(other), visible(game));
    assert.equal(p.contains(set.evs, set.nature, set.ivs || {}), hp !== 100);
  }
};
