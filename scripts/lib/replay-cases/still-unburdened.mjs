/**
 * What an ability did as an item went lasts for as long as its holder stays. The order it makes impossible shows turns
 * later, when nothing left to ask of it would tell, so what else it could have goes back to when it came in.
 */
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Hawlucha', ability: 'Limber', item: 'White Herb', moves: ['Swords Dance', 'Roost'], nature: 'Adamant', evs: { hp: 252, atk: 252 } }],
    [{ species: 'Barraskewda', ability: 'Swift Swim', moves: ['Scary Face', 'Agility'], nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Roost'] }],
  ],
  lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ...Array(6).fill(['move 2', 'switch 2']), ['move 2', 'move 1'], ['move 2', 'move 2']], channel: 0, seed: '1,2,3,4',
  guess: ([[hawlucha]]) => { hawlucha.ability = 'Unburden'; }, maxTrials: 3,
}];
