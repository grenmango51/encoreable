import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const item of ['Heavy-Duty Boots', 'Leftovers']) {
    const { observed } = played('gen9doublesou@@@+ability:commander', [
      [{ species: 'Pikachu', ability: 'Static', level: 5, moves: ['Growl'] },
        { species: 'Yungoos', ability: 'Stakeout', level: 5, moves: ['Leer'] },
        { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] },
        { species: 'Tatsugiri', ability: 'Commander', item, moves: ['Protect'] }],
      [{ species: 'Tyranitar', ability: 'Unnerve', moves: ['Stealth Rock'] },
        { species: 'Torkoal', ability: 'Drought', moves: ['Eruption'] }],
    ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', '']], 0);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1671062400' : l);
    const line = '|-activate|p1b: Tatsugiri|ability: Commander';
    const at = dated.indexOf(line + '|[of] p1a: Dondozo');
    assert(dated[at - 1].startsWith('|-damage|p1a: Dondozo|'));
    const old = dated.slice();
    old[at] = line;
    old.splice(at - 1, 0, ...old.splice(at, 6));
    assert.deepEqual(inTodaysLines(old), dated);
    assert.deepEqual(inTodaysLines(dated), dated);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
