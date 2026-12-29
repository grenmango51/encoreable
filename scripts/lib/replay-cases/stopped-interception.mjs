import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const mega of [false, true]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Tyranitarite', moves: ['Pursuit', 'Stealth Rock'] }],
      [{ species: 'Breloom', ability: 'Poison Heal', moves: ['Spore'] },
        { species: 'Gliscor', ability: 'Poison Heal', moves: ['Earthquake'] }],
    ], ['team 1', 'team 12'], [['move 2', 'move 1'], [mega ? 'move 1 mega' : 'move 1', 'switch 2']], 0);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1786700454' : l);
    const old = dated.filter(l => !l.endsWith('|move: Pursuit'));
    assert.equal(dated.length, old.length + 1);
    assert.deepEqual(inTodaysLines(dated), dated);
    assert.deepEqual(inTodaysLines(old), dated);
    const pivot = old.map(l => l.startsWith('|switch|p2a: Gliscor|') ? l + '|[from] U-turn' : l);
    assert.deepEqual(inTodaysLines(pivot), pivot);
  }
};
