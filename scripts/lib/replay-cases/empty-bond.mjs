import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const move of ['Misty Explosion', 'Dazzling Gleam']) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Trick Room', move], item: 'Life Orb', evs: { spa: 252, hp: 252 } }],
      [{ species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy',
        evs: { spe: 252, atk: 252, hp: 4 }, moves: ['Destiny Bond', 'Moonblast'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
    const bond = '|-activate|p2a: Iron Valiant|move: Destiny Bond';
    const target = observed.indexOf('|faint|p2a: Iron Valiant');
    const attacker = observed.indexOf('|faint|p1a: Hatterene');
    assert(target > 0 && attacker > 0);
    assert.equal(observed.includes(bond), target < attacker);
    assert.deepEqual(inTodaysLines(observed), observed);
    if (attacker < target) assert.deepEqual(inTodaysLines(observed.toSpliced(target + 1, 0, bond)), observed);
  }
  // The other faint can be the attacker's or the holder's partner's.
  // Only in the former case has the announcement disappeared.
  for (const move of ['Misty Explosion', 'Dazzling Gleam']) {
    const { observed } = played('gen9doublesou', [
      [{ species: 'Hatterene', ability: 'Magic Bounce', moves: [move], item: 'Life Orb', evs: { spa: 252, hp: 252 } },
        { species: 'Toxapex', ability: 'Regenerator', moves: ['Protect'] }],
      [{ species: 'Goomy', level: 5, ability: 'Sap Sipper', moves: ['Tackle'], item: move === 'Misty Explosion' ? 'Focus Sash' : '' },
        { species: 'Iron Valiant', level: 80, ability: 'Quark Drive', item: 'Booster Energy',
          evs: { spe: 252, atk: 252, hp: 4 }, moves: ['Destiny Bond'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0);
    const bond = '|-activate|p2b: Iron Valiant|move: Destiny Bond';
    const target = observed.indexOf('|faint|p2b: Iron Valiant');
    assert(observed[target - 1]?.startsWith('|faint|'));
    assert.equal(observed.includes(bond), move === 'Dazzling Gleam');
    assert.deepEqual(inTodaysLines(observed), observed);
    if (!observed.includes(bond)) assert.deepEqual(inTodaysLines(observed.toSpliced(target + 1, 0, bond)), observed);
  }
  // The first of two that it knocks out takes it along, and there is nobody left for the other to take.
  const { observed } = played('gen9doublesou', [
    [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Dazzling Gleam'], nature: 'Modest', evs: { spa: 252 } }, { species: 'Toxapex', ability: 'Regenerator', moves: ['Protect'] }],
    ['Gengar', 'Houndoom'].map(species => ({ species, ability: species === 'Gengar' ? 'Cursed Body' : 'Flash Fire', level: 51, moves: ['Destiny Bond'], evs: { spe: 252 } })),
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,4');
  const faints = observed.flatMap((line, at) => (line.startsWith('|faint|p2') ? [at] : []));
  assert(faints.length === 2 && observed.filter(line => line.endsWith('|move: Destiny Bond')).length === 1, observed.join('\n'));
  assert.deepEqual(inTodaysLines(observed), observed);
  const second = observed[faints[1]].split('|')[2];
  assert.deepEqual(inTodaysLines(observed.toSpliced(faints[1] + 1, 0, `|-activate|${second}|move: Destiny Bond`)), observed);
};
