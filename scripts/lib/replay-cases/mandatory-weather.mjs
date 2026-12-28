import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Kingdra', ability: 'Swift Swim', moves: ['Rain Dance', 'Surf'] }],
    [{ species: 'Regice', ability: 'Clear Body', moves: ['Ice Beam'], item: 'Quick Claw' }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0, '4,2,3,4');
  const dated = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1780000000' : l);
  const allowed = lines => formatWhenPlayed('gen3ou', lines).includes('+item:quickclaw');
  assert(!allowed(dated.slice(0, dated.indexOf('|turn|2'))));
  assert(allowed(dated));
  const suppressed = played('gen3ou', [
    [{ species: 'Kingdra', ability: 'Swift Swim', moves: ['Rain Dance', 'Surf'] }],
    [{ species: 'Golduck', ability: 'Cloud Nine', moves: ['Surf'], evs: { spe: 252 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  assert(!allowed(suppressed.observed.map(l => l.startsWith('|t:|') ? '|t:|1780000000' : l)));
};
