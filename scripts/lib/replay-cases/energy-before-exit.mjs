import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';

export default ({ played }) => {
  // A later pair of entrances can need the older ordering of the
  // energy and an ability. It must still precede the lead's exit.
  const play = formatid => battleLines(played(formatid, [
    [{ species: 'Salamence', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', item: 'Eject Pack', moves: ['Protect'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Protect'] },
      { species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] }],
  ], ['team 12', 'team 123'], [['', 'switch 3, pass']], 0).observed);
  const now = play('gen9doublesou');
  const at = now.indexOf('|-enditem|p2b: Iron Valiant|Booster Energy');
  assert(at > 0 && now[at + 3].endsWith('|Eject Pack'));
  assert.deepEqual(play('gen9doublesou@@@delayedenergymod'), now);
};
