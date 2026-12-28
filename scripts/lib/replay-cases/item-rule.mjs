import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { checkedTeam } from '../replay-teams.mjs';

export default async ({ played, readOff }) => {
  // Both items pass checkItem. The set rule rejects one of them
  // unless the format itself explicitly allows it.
  for (const format of ['gen9championsnationaldex', 'gen9nationaldex']) {
    const set = { species: 'Garchomp', ability: 'Rough Skin', item: 'Normal Gem', moves: ['Protect'], evs: { hp: 32 } };
    const lead = { ...set, species: 'Slowbro', ability: 'Regenerator', item: '' };
    const alt = { ...set, item: 'Dragon Gem' };
    assert(!checkedTeam(format, [alt], 'p2', { trial: true }));
    for (const lifted of [false, true]) {
      const formatid = lifted ? format + '@@@+item:dragongem' : format;
      const game = played(formatid, [[set], [lead, lifted ? alt : set]], ['team 1', 'team 12'], [['move 1', 'move 1']], 1);
      const sets = [game.sets[0], [game.sets[1][0], readOff(game)[1][1]]];
      const result = await inferSpreads({ ...game, sets, known: [true, false] });
      assert(result.complete);
      const { items } = result.equipment.get('p2:1');
      assert(items.includes(set.item));
      assert.equal(items.includes(alt.item), lifted);
    }
  }
};
