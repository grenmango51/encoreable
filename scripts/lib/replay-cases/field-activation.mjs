import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const [source, setter, holder, ability] of [
    ['Tapu Koko', 'Electric Surge', 'Iron Treads', 'Quark Drive'],
    ['Ninetales', 'Drought', 'Great Tusk', 'Protosynthesis'],
  ]) {
    const field = { species: source, ability: setter, moves: ['Protect'], evs: { hp: 252, spe: 252 } };
    const active = { species: holder, ability, item: 'Air Balloon', moves: ['Protect'] };
    const bench = { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] };
    const dated = game => game.observed.map(l => l.startsWith('|t:|') ? '|t:|1710504000' : l);
    // A faster setter's change activates the holder immediately.
    const both = dated(played('gen9nationaldex', [[field], [active]], ['team 1', 'team 1'], [], 0));
    const at = both.findIndex(l => l.endsWith('|Air Balloon'));
    assert(at > 2 && both[at - 2].endsWith('ability: ' + ability));
    assert.deepEqual(inTodaysLines(both), both);
    // On an existing field it activates at its own entrance instead.
    const later = dated(played('gen9nationaldex', [[field], [bench, active]], ['team 1', 'team 12'], [['move 1', 'switch 2']], 0));
    const old = later.slice(), i = old.findIndex(l => l.endsWith('|Air Balloon'));
    assert(i > 0 && old[i + 1].endsWith('ability: ' + ability));
    old.splice(i + 2, 0, ...old.splice(i, 1));
    assert.deepEqual(inTodaysLines(old), later);
  }
};
