import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = ability => played('gen9ou', [
    [{ species: 'Polteageist', ability, item: 'Choice Specs', nature: 'Modest', moves: ['Shadow Ball'], evs: { spa: 252 } }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'], evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 2);
  const game = match('Weak Armor');
  const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
  const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true], maxTrials: 150 });
  assert(result.equipment.get('p1:0').items.length > 1);
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  assert(result.events.some(e => e.damage));
  assert(p.spreads < p.from);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  for (const ability of ['Weak Armor', 'Cursed Body']) {
    const other = match(ability);
    assert.deepEqual(visible(other), visible(game));
    assert(result.equipment.get(p.id).abilities.includes(ability));
    const set = other.sets[0][0];
    assert(p.contains(set.evs, set.nature, set.ivs));
  }
};
