import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = (hp, channel) => played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Calm Mind', 'Leech Seed'], item: 'Leftovers', evs: { hp: channel === 2 ? hp : 252 } }],
    [{ species: 'Starmie', ability: 'Natural Cure', moves: ['Ice Beam', 'Recover'], evs: { hp: channel === 1 ? hp : 252 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], channel, '1,2,3,3');
  for (const channel of [1, 2]) {
    const game = match(252, channel), s = 2 - channel, side = 'p' + (s + 1);
    const hidden = setsFromLog(game.observed, side, game.formatid, { standIn: true, channel });
    const sets = game.sets.with(s, hidden.sets);
    const result = await inferSpreads({ ...game, sets, known: [s === 1, s === 0] });
    assert(result.complete);
    const p = result.pokemon.find(p => p.id === side + ':0');
    // From one side the exact heal constrains the other's loss.
    // From the other the exact loss constrains the hidden heal.
    const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
    for (const hp of [100, 236, 248, 252]) {
      const other = match(hp, channel), set = other.sets[s][0];
      if (hp === 100) assert.notDeepEqual(visible(other), visible(game));
      else assert.deepEqual(visible(other), visible(game));
      assert.equal(p.contains(set.evs, set.nature, set.ivs || {}), hp !== 100);
    }
  }
};
