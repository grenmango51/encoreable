import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // A move may name its source only after its user's announcement.
  for (const seed of ['1,2,3,4', '2,2,3,4']) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Pursuit', 'Stealth Rock'] }],
      [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Confuse Ray'] },
        { species: 'Gliscor', ability: 'Poison Heal', moves: ['Earthquake'] }],
    ], ['team 1', 'team 12'], [['move 2', 'move 1'], ['move 1', 'switch 2']], 0, seed);
    const at = observed.indexOf('|-activate|p2a: Gengar|move: Pursuit');
    assert(at >= 0 && observed[at + 1].endsWith('|confusion'));
    assert.deepEqual(inTodaysLines(observed.toSpliced(at, 1)), observed);
    assert.deepEqual(inTodaysLines(observed), observed);
  }

  // A pivot makes its replacement request before the interception.
  const game = played('gen9nationaldex', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Pursuit', 'Stealth Rock'] }],
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Thunder Wave', 'U-turn'] },
      { species: 'Gliscor', ability: 'Poison Heal', moves: ['Earthquake'] }],
  ], ['team 1', 'team 12'], [['move 2', 'move 1'], ['move 1', 'move 2'], ['', 'switch 2']], 0, '9,2,3,4');
  const current = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1786700454' : l);
  const at = current.indexOf('|-activate|p2a: Zapdos|move: Pursuit');
  assert(at >= 0 && current[at + 1] === '|cant|p1a: Tyranitar|par');
  assert.deepEqual(inTodaysLines(current.toSpliced(at, 1)), current);
  assert.deepEqual(inTodaysLines(current), current);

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
    // What the room says in between is no part of the battle.
    assert.deepEqual(inTodaysLines(old.flatMap(l => [l, '|inactive|A has 90 seconds left.', '|c|☆B|gl', '|j| C'])), dated);
    const pivot = old.map(l => l.startsWith('|switch|p2a: Gliscor|') ? l + '|[from] U-turn' : l);
    assert.deepEqual(inTodaysLines(pivot), pivot);
  }
};
