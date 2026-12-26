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
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  const read = async (game, alternate) => {
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false] });
    assert(result.complete);
    const items = result.equipment.get('p2:0').items;
    const p = result.pokemon.find(p => p.id === 'p2:0');
    assert.deepEqual(visible(game), visible(alternate));
    for (const other of [game, alternate]) {
      const set = other.sets[1][0];
      assert(items.includes(set.item || ''));
      assert(p.contains(set.evs, set.nature, set.ivs || {}));
    }
    return { p, items };
  };
  const { p, items } = await read(game, race(60, 30, 'Heavy-Duty Boots'));
  assert.equal(p.initialStats?.spe.count, 1);
  assert(!items.includes('Power Anklet'));

  // The same change of order after a boost needs no tie. Very
  // different investments and two items can both explain it.
  await read(race(4, 31, '', 'Agility'), race(252, 31, 'Power Anklet', 'Agility'));

  // Moving first and taking weather damage second can also prove a
  // tie. If the move itself changed Speed, ask again at the weather.
  const storm = (format, move, spe, item = '') => played(format, [
    [{ species: 'Gyarados', ability: 'Moxie', moves: ['Sandstorm'] }],
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: [move], item, evs: { hp: 252, spe } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,2');
  const tie = await read(storm('gen9ou', 'Roost', 8), storm('gen9ou', 'Roost', 8, 'Heavy-Duty Boots'));
  assert.deepEqual(tie.p.initialStats?.spe, { min: 198, max: 198, count: 1 });
  await read(storm('gen9nationaldex', 'Curse', 252), storm('gen9nationaldex', 'Curse', 4, 'Choice Scarf'));
};
