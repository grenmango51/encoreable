import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const race = (spe, iv = 31, item = '', move = 'Roost') => played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'] }],
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: [move], evs: { spe }, ivs: { spe: iv }, item }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 1, '1,2,3,3');
  const game = race(56);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|move|')).map(l => l.slice(6, 8)), ['p1', 'p2', 'p2', 'p1']);
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false] });
    assert(result.complete);
    const items = result.equipment.get('p2:0').items;
    assert(items.length > 1);
    return { p: result.pokemon.find(p => p.id === 'p2:0'), items };
  };
  const { p, items } = await read(game);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  for (const other of [game, race(60, 30, 'Heavy-Duty Boots')]) {
    assert.deepEqual(visible(game), visible(other));
    const set = other.sets[1][0];
    assert(items.includes(set.item || ''));
    assert(p.contains(set.evs, set.nature, set.ivs));
  }
  assert.equal(p.initialStats?.spe.count, 1);
  assert(!items.includes('Power Anklet'));

  // The same change of order after a boost needs no tie. Very
  // different investments and two items can both explain it.
  const boosted = race(4, 31, '', 'Agility');
  const { p: q, items: boostedItems } = await read(boosted);
  for (const other of [boosted, race(252, 31, 'Power Anklet', 'Agility')]) {
    assert.deepEqual(visible(boosted), visible(other));
    const set = other.sets[1][0];
    assert(boostedItems.includes(set.item || ''));
    assert(q.contains(set.evs, set.nature, set.ivs));
  }
};
