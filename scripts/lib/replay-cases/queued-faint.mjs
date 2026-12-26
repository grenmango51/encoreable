import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = atk => played('gen3ou', [
    [{ species: 'Metagross', ability: 'Clear Body', moves: ['Explosion'], evs: { atk, hp: 4 } },
      { species: 'Abra', ability: 'Synchronize', moves: ['Calm Mind'] }],
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes'], evs: { def: 252, hp: 252 } }],
  ], ['move 1', 'move 1'], [], 2);
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
    const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true] });
    assert(result.complete);
    return result;
  };
  const game = match(0), result = await read(game);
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

  // Some older battles cleared status as the faint was queued.
  // The damage with today's status cannot settle that investment.
  const burned = played('gen3ou', [
    [{ ...game.sets[0][0], moves: ['Agility', 'Explosion'] }, game.sets[0][1]],
    [{ species: 'Weezing', ability: 'Levitate', moves: ['Will-O-Wisp'] }, game.sets[1][0]],
  ], ['move 1', 'move 1'], [['move 2', 'switch 2']], 2, '1,2,3,2');
  assert(burned.observed.includes('|-status|p1a: Metagross|brn'));
  const other = (await read(burned)).pokemon.find(p => p.id === 'p1:0');
  assert(!other.initialStats?.atk);
};
