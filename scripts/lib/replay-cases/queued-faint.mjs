import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = atk => played('gen3ou', [
    [{ species: 'Metagross', ability: 'Clear Body', moves: ['Explosion'], evs: { atk, hp: 4 } },
      { species: 'Abra', ability: 'Synchronize', moves: ['Calm Mind'] }],
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes'], evs: { def: 252, hp: 252 } }],
  ], ['move 1', 'move 1'], [], 2);
  const game = match(0);
  const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
  const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true] });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  assert(result.equipment.get(p.id).items.length > 1);
  assert(p.initialStats?.atk);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  for (const atk of [0, 4, 252]) {
    const other = match(atk), set = other.sets[0][0];
    if (atk === 252) assert.notDeepEqual(visible(other), visible(game));
    else assert.deepEqual(visible(other), visible(game));
    assert.equal(p.contains(set.evs, set.nature, set.ivs || {}), atk !== 252);
  }
};
