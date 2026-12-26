import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // At half health before entry, the revived holder eats before
  // either switch-in ability. Nothing on entry caused the recovery.
  const game = played('gen9doublesou', [
    [{ species: 'Rabsca', ability: 'Telepathy', moves: ['Revival Blessing', 'Protect'] },
      { species: 'Azelf', ability: 'Levitate', moves: ['Explosion'], item: 'Sitrus Berry' },
      { species: 'Weezing', ability: 'Levitate', moves: ['Memento'] },
      { species: 'Chi-Yu', ability: 'Beads of Ruin', moves: ['Protect'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot', 'Make It Rain'], item: 'Iron Ball', nature: 'Quiet', ivs: { spe: 0 } },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind']}],
  ], ['team 1234', 'team 12'], [
    ['move 2, move 1', 'move 1, move 1'], ['pass, switch 3', ''],
    ['move 1, move 1 2', 'move 2, move 1'], ['switch 3, pass', ''],
    ['switch 3, switch 4', ''],
  ], 0);
  const then = ['|t:|1713565810', ...game.observed];
  const eaten = then.indexOf('|-enditem|p1a: Azelf|Sitrus Berry|[eat]');
  assert(eaten > 0 && then[eaten + 2] === '|-ability|p1b: Chi-Yu|Beads of Ruin');
  assert.deepEqual(inTodaysLines(then), then);
};
