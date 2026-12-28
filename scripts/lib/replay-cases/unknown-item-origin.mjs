import assert from 'node:assert/strict';
import { setsFromLog } from '../replay-source.mjs';

export default ({ played }) => {
  // A contact transfer and two exchanges. The last attacker still
  // holds the item it received, so the new target can keep its own.
  for (const channel of [0, 1, 2]) {
    const game = played('gen9ou', [
      [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Trick'] },
       { species: 'Gliscor', ability: 'Poison Heal', item: 'Toxic Orb', moves: ['Protect'] }],
      [{ species: 'Iron Treads', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Rapid Spin', 'Stealth Rock'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['switch 2', 'move 1']], channel);
    assert(game.observed.includes('|-item|p2a: Iron Treads|Sticky Barb|[from] move: Trick'));
    assert(game.observed.includes('|-status|p1a: Gliscor|tox|[from] item: Toxic Orb'));
    const [[, target], [attacker]] = ['p1', 'p2'].map(side => setsFromLog(game.observed, side, game.formatid, { channel }).sets);
    assert.equal(target.item, 'Toxic Orb');
    assert.equal(target.boxes.item, 'read');
    assert.equal(attacker.item, 'Booster Energy');
  }
};
