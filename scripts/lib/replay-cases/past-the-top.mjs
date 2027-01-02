/**
 * Under Trick Room the slower of two goes first, until a Speed gets so high that Showdown's own
 * number for it comes round: that one goes before all others. A set that is as fast as most are
 * can be past that where the real one is not, and the other way about.
 */
const spare = [
  { species: 'Corviknight', ability: 'Pressure', moves: ['Roost'] },
  { species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'] },
];
const fast = more => [{ species: 'Regieleki', ability: 'Transistor', item: 'Leftovers', moves: ['Agility', 'Thunderbolt', 'Rapid Spin'], evs: { hp: 252, spa: 4 }, ...more }, ...spare];
const slow = [{ species: 'Hatterene', ability: 'Magic Bounce', item: 'Leftovers', moves: ['Calm Mind', 'Trick Room', 'Draining Kiss'], nature: 'Quiet', evs: { hp: 252 } }, ...spare];
const choices = [['move agility', 'move trickroom'], ['move agility', 'move calmmind'], ['move agility', 'move calmmind'],
  ['move rapidspin', 'move drainingkiss'], ['move rapidspin', 'move calmmind']];
const row = (real, other) => ({ formatid: 'gen9ou', teams: [fast(real), slow], lead: ['team 123', 'team 123'], choices, channel: 0, seed: '1,2,3,4', maxTrials: 4,
  guess: sets => { const set = sets[0].find(x => x.species === 'Regieleki'); Object.assign(set, other); } });

export const battles = [
  // 436 four times is under it, 548 four times is past it.
  row({ nature: 'Docile' }, { nature: 'Timid', evs: { spa: 252, spd: 4, spe: 252 } }),
  row({ nature: 'Timid', evs: { hp: 252, spa: 4, spe: 252 } }, { nature: 'Modest', evs: { hp: 252, spa: 252, spd: 4 } }),
];
