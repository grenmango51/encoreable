import assert from 'node:assert/strict';

// What a Focus Sash, a Sturdy or an Endure left at 1 HP would have been knocked out. A guess that is too weak for that is
// made to do it, and the solver is still told what its hit does by itself: what keeps the 1 HP took no share of that.
const TARGETS = [['Sturdy', 'Leftovers', 'Iron Defense'], ['Keen Eye', 'Focus Sash', 'Iron Defense'], ['Keen Eye', 'Leftovers', 'Endure']];

export default async ({ played, heldTo }) => {
  for (const [ability, item, move] of TARGETS) {
    const target = { species: 'Skarmory', ability, item, nature: 'Impish', evs: { hp: 252, spd: 128 }, moves: [move] };
    const game = attacker => played('gen9nationaldex', [[{ species: 'Moltres', ability: 'Flame Body', moves: ['Flamethrower'], ...attacker }], [target]],
      ['team 1', 'team 1'], [['move 1', 'move 1']], -1);
    const left = ({ observed }) => observed.find(line => line.startsWith('|-damage|p2a: ')).split('|')[3].split('/').map(Number);
    const strong = game({ nature: 'Modest', evs: { spa: 252, spe: 252 } }), weak = game({ nature: 'Timid', evs: { spe: 252 } }), [hp, most] = left(weak);
    assert(left(strong)[0] === 1 && hp > 1, item);
    const { hits: [hit] } = await heldTo(strong, weak.sets);
    assert(hit && hit.top * hit.low - 1 <= most - hp && most - hp <= hit.top, `${ability} ${item} ${move}`);
  }
};
