import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = hp => played('gen3ou', [
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes', 'Protect'] }],
    [{ species: 'Abra', ability: 'Synchronize', moves: ['Calm Mind'] },
      { species: 'Snorlax', ability: 'Immunity', item: 'Leftovers', moves: ['Rest'], evs: { hp, atk: 4 } }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'switch 2']], 1);
  const game = match(0);
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false] });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p2:1');
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  // Two investments show the same loss and heal. A third shows a
  // different loss but ends at the very same displayed HP.
  for (const hp of [0, 4, 12]) {
    const other = match(hp), set = other.sets[1][1];
    if (hp === 12) assert.notDeepEqual(visible(other), visible(game));
    else assert.deepEqual(visible(other), visible(game));
    assert.equal(p.contains(set.evs, set.nature, set.ivs || {}), hp !== 12);
  }
};
