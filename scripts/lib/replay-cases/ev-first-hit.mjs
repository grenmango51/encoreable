import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The simulator changes the power between strikes. Only the first
  // has an untouched target and a replayable preparation.
  for (const channel of [1, 2]) {
    const make = value => played('gen9ou', [
      [{ species: 'Corviknight', ability: 'Pressure', moves: ['Bulk Up'],
        evs: { hp: 252, def: channel === 2 ? value : 252 }, nature: 'Impish' }],
      [{ species: 'Weavile', ability: 'Pressure', moves: ['Triple Axel'], item: channel === 1 ? 'Choice Band' : 'Leftovers',
        evs: { atk: channel === 1 ? value : 252 }, nature: 'Adamant' }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], channel);
    const game = make(252), other = make(248);
    assert(verifiedReplay(game.observed, other.observed).match);
    assert.equal(game.observed.filter(l => l.startsWith('|-damage|')).length, 3);
    const known = [channel === 1, channel === 2];
    const sets = game.sets.map((team, i) => known[i] ? team : team.map(s => ({ ...s, boxes: { item: 'assumed' } })));
    const result = await inferSpreads({ ...game, sets, known });
    assert(result.complete && !result.warnings.length);
    const id = channel === 1 ? 'p2:0' : 'p1:0';
    const target = result.pokemon.find(p => p.id === id);
    assert.equal(result.events.filter(e => e.damage).length, 1);
    for (const { sets } of [game, other]) {
      const [s] = sets[known.indexOf(false)];
      assert(target.contains(s.evs, s.nature, s.ivs));
      assert(result.equipment.get(id).items.includes(s.item || ''));
    }
    if (channel === 1) assert.deepEqual(result.equipment.get(id).items, ['Choice Band']);
    else assert(!target.contains({ hp: 4, def: 4 }, 'Hasty', { hp: 0, def: 0 }));
  }
};
