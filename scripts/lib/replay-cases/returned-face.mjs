import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Eiscue', ability: 'Ice Face', moves: ['Iron Defense'] },
      { species: 'Abomasnow', ability: 'Soundproof', moves: ['Protect', 'Snowscape'] },
      { species: 'Yungoos', level: 5, ability: 'Stakeout', moves: ['Protect'] }],
    [{ species: 'Pikachu', level: 5, ability: 'Static', moves: ['Quick Attack', 'Growl'] },
      { species: 'Golem', level: 60, ability: 'Sturdy', moves: ['Iron Defense', 'Explosion'] },
      { species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] }],
  ], ['team 123', 'team 123'], [
    ['move 1, move 1', 'move 1 1, move 1'],
    ['switch 3, move 2', 'move 2, move 2'],
    ['switch 3, pass', 'switch 3, pass'],
  ], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1717872000' : l);
  const at = dated.lastIndexOf('|-activate|p1a: Eiscue|ability: Ice Face');
  assert(dated[at + 1].startsWith('|detailschange|p1a: Eiscue|'));
  assert.equal(dated[at - 3], '|-ability|p2a: Incineroar|Intimidate|boost');
  const old = dated.slice();
  old.splice(at - 3, 0, ...old.splice(at, 2));
  assert.deepEqual(inTodaysLines(old), dated);
  assert.deepEqual(inTodaysLines(observed), observed);
};
