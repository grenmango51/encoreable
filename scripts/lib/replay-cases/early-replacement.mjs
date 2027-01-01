import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const mon = (species, ability, item, spe = 4) => ({ species, ability, item, evs: { spe }, moves: ['Protect'] });
  const start = (partner, reserve = mon('Incineroar', 'Intimidate')) => played('gen9doublesou', [
    [mon('Salamence', 'Intimidate', '', 252), mon('Slowbro', 'Regenerator')],
    [mon('Gholdengo', 'Good as Gold', 'Eject Pack'), partner, reserve],
  ], ['team 12', 'team 123'], [['', 'switch 3, pass']], 0).observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);

  const energy = mon('Iron Valiant', 'Quark Drive', 'Booster Energy');
  for (const [partner, count] of [[energy, 3], [mon('Minior', 'Shields Down', 'White Herb'), 1]]) {
    const today = start(partner), old = today.slice();
    const at = old.findIndex(l => l.startsWith('|-formechange|') || l.endsWith('|Booster Energy'));
    const pack = old.findIndex(l => l.endsWith('|Eject Pack'));
    assert(at > 0 && pack > at);
    // Old logs let the Pack interrupt the drops. The other lead
    // finished its entry only after the replacement switched in.
    const delayed = old.splice(at, count);
    old.splice(old.findIndex(l => l.startsWith('|switch|p2a: Incineroar|')) + 1, 0, ...delayed);
    old.splice(at - 1, 0, ...old.splice(pack - count, 1));
    assert.deepEqual(inTodaysLines(old), today);
    assert.deepEqual(inTodaysLines(today), today);
  }
  // An item belonging to the replacement stays after the switch.
  const later = start(mon('Clefable', 'Magic Guard'), energy);
  assert(later.some(l => l.endsWith('|Booster Energy')));
  assert.deepEqual(inTodaysLines(later), later);
};
