import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = (ability, item = 'Choice Specs', spa = 252) => played('gen9ou', [
    [{ species: 'Polteageist', ability, item, nature: 'Modest', moves: ['Shadow Ball'], evs: { spa } }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'], evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 2);
  const game = match('Weak Armor');
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
    const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true], maxTrials: 150 });
    assert(result.complete);
    return result;
  };
  const result = await read(game);
  assert.deepEqual(result.equipment.get('p1:0').items, ['Choice Specs']);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  assert(result.events.some(e => e.damage));
  assert(p.spreads < p.from);
  // A slow item cannot explain this order and also deal the damage.
  assert(p.initialStats?.spe);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  for (const ability of ['Weak Armor', 'Cursed Body']) {
    const other = match(ability);
    assert.deepEqual(visible(other), visible(game));
    assert(result.equipment.get(p.id).abilities.includes(ability));
    const set = other.sets[0][0];
    assert(p.contains(set.evs, set.nature, set.ivs || {}));
  }

  // The same smaller loss is possible with boosted and unboosted
  // attacks. Neither a whole item class nor either spread may go.
  const weaker = match('Weak Armor', '', 252);
  const two = await read(weaker);
  const q = two.pokemon.find(p => p.id === 'p1:0');
  for (const other of [weaker, match('Weak Armor', 'Spell Tag', 8)]) {
    assert.deepEqual(visible(other), visible(weaker));
    const set = other.sets[0][0];
    assert(two.equipment.get(q.id).items.includes(set.item || ''));
    assert(q.contains(set.evs, set.nature, set.ivs || {}));
  }
};
