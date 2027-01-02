/**
 * An ability that makes a hit stronger from a third of its user's HP on (Overgrow), with the HP shown as 34% on the turn
 * it attacks: what that hit takes says which side of the third it was on, so the hits before it have to leave it there.
 */
const rest = [{ species: 'Corviknight', ability: 'Pressure', moves: ['Roost'] }, { species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'] }];
const teams = [
  [{ species: 'Dusknoir', ability: 'Pressure', item: 'Leftovers', moves: ['Night Shade', 'Shadow Sneak', 'Protect'], evs: { hp: 252, spe: 4 } }, ...rest],
  [{ species: 'Torterra', ability: 'Overgrow', item: 'Rocky Helmet', moves: ['Seed Bomb', 'Synthesis', 'Protect'], evs: { hp: 156, spe: 4 } }, ...rest],
];
const choices = [['move nightshade', 'move seedbomb'], ['move nightshade', 'move seedbomb'], ['move shadowsneak', 'move seedbomb'], ['move shadowsneak', 'move seedbomb']];

export const battles = ['51,2,3,4', '59,2,3,4'].map(seed => ({ formatid: 'gen9ou', teams, lead: ['team 123', 'team 123'], choices, channel: 0, seed, maxTrials: 2 }));
