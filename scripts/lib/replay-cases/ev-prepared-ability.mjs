import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (ability, atk, pair = false) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Conkeldurr', ability, moves: pair ? ['Ice Punch', 'Drain Punch'] : ['Ice Punch'],
      evs: pair ? { hp: 4, atk } : { atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']].slice(0, pair ? 2 : 1), 1);
  // Two different preparations can reach the same high loss. At a
  // lower loss, the ability in the inert class must also survive.
  const read = async (game, other) => {
    assert(verifiedReplay(game.observed, other.observed).match);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    const { abilities } = r.equipment.get(attacker.id);
    for (const { sets } of [game, other]) {
      const s = sets[1][0];
      assert(attacker.contains(s.evs, s.nature, s.ivs));
      assert(abilities.includes(s.ability));
    }
    return { abilities, attacker };
  };
  const high = await read(play('Iron Fist', 252), play('Sheer Force', 128));
  assert(!high.abilities.includes('Guts'));
  await read(play('Iron Fist', 4), play('Guts', 252));

  // At 100 Attack EVs the first loss fits one ability and the
  // second another. Neither ability explains both hits together.
  const checkPair = async pair => {
    const losses = game => game.observed.filter(l => l.startsWith('|-damage|'));
    const game = pair('Sheer Force', 4);
    const first = losses(pair('Iron Fist', 100)), second = losses(pair('Guts', 100));
    assert.deepEqual(losses(game), [first[0], second[1]]);
    assert.notDeepEqual(losses(game), first);
    assert.notDeepEqual(losses(game), second);
    const both = await read(game, pair('Sheer Force', 0));
    assert(!both.attacker.contains({ hp: 4, atk: 100 }, 'Adamant', { atk: 31 }));
    return both;
  };
  const both = await checkPair((ability, atk) => play(ability, atk, true));
  assert.deepEqual(both.abilities, ['Sheer Force']);

  // The target changes forme before the first hit. The ordinary
  // stat table leaves this to the shared reader, which compares
  // every preparation through the target's Damage event.
  await checkPair((ability, atk) => played('gen9nationaldex', [
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off'],
      evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Conkeldurr', ability, moves: ['Ice Punch', 'Drain Punch'], evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1 mega', 'move 1'], ['move 1', 'move 2']], 1));
};
