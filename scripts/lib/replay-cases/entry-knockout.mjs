import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const [species, level, ability] of [['Great Tusk', 60, 'Protosynthesis'], ['Pikachu', 5, 'Static']]) {
    const { observed } = played('gen9doublesou', [
      [{ species, level, ability, moves: ['Endure'] },
        { species: 'Yungoos', ability: 'Stakeout', level: 5, moves: ['Protect', 'Leer'] },
        { species: 'Amoonguss', ability: 'Regenerator', level: 5, moves: ['Growth'] },
        { species: 'Walking Wake', ability: 'Protosynthesis', item: 'Heavy-Duty Boots', moves: ['Protect'] }],
      [{ species: 'Tyranitar', ability: 'Unnerve', moves: ['Stealth Rock', 'Protect'] },
        { species: 'Torkoal', ability: 'Drought', item: 'Choice Specs', moves: ['Eruption'] }],
    ], ['team 1234', 'team 12'], [
      ['move 1, move 1', 'move 1, move 1'], ['switch 3, move 2', 'move 2, move 1'], ['switch 3, switch 4', ''],
    ], 0);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1717872000' : l);
    const at = dated.indexOf('|-activate|p1b: Walking Wake|ability: Protosynthesis');
    const fell = dated.indexOf(`|faint|p1a: ${species}`);
    assert(fell > 0 && at === fell + (species === 'Great Tusk' ? 2 : 1));
    const old = dated.slice();
    old.splice(fell - 1, 0, ...old.splice(at, 2));
    assert.deepEqual(inTodaysLines(old), dated);
    assert.deepEqual(inTodaysLines(dated), dated);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
