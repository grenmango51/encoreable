// Jumpluff was taunted, so it had chosen an attack. The Encore put its Sleep Powder there, which the Taunt then stopped.
// All four moves it was guessed to know are status moves, so there it only struggles.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Jumpluff', ability: 'Infiltrator', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Sleep Powder', 'Tailwind', 'Acrobatics'] }, { species: 'Blissey', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Calm Mind'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Taunt', 'Encore', 'Protect'] }, { species: 'Hatterene', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Calm Mind'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 1', 'move 3, move 1'], ['move 2, move 2', 'move 1 1, move 2'], ['move 3 1, move 1', 'move 2 1, move 2']],
  guess: ([[jumpluff]]) => { Object.assign(jumpluff, { moves: ['Sleep Powder', 'Tailwind', 'Rage Powder', 'Sunny Day'] }).boxes.standIns = ['Rage Powder', 'Sunny Day']; },
  most: 30,
}];
