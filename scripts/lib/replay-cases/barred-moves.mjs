// Weezing struggles on its first turn in: its Assault Vest bars all it knows, and it was only guessed to know an attack.
// Toxapex had an attack to show before, and Taunt bars the rest.
const hidden = [{ species: 'Weezing-Galar', ability: 'Levitate', nature: 'Bold', item: 'Assault Vest', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Will-O-Wisp'] }];
const foe = { species: 'Garganacl', ability: 'Purifying Salt', nature: 'Careful', evs: { hp: 252, atk: 252 }, moves: ['Salt Cure', 'Recover'] };
export const battles = [{
  formatid: 'gen9ou',
  teams: [hidden, [foe]],
  lead: ['team 1', 'team 1'],
  choices: [['move 1', 'move 1'], ['move 1', 'move 1']],
  guess: ([[weezing]]) => { Object.assign(weezing, { item: '', moves: ['Sludge Bomb'] }).boxes.standIns = ['Sludge Bomb']; },
  most: 60,
}, {
  formatid: 'gen9ou',
  teams: [[{ species: 'Toxapex', ability: 'Regenerator', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Recover', 'Toxic Spikes'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Taunt', 'Moonblast'] }]],
  lead: ['team 1', 'team 1'],
  choices: [['move 2', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2']],
  guess: ([[toxapex]]) => { Object.assign(toxapex, { moves: ['Toxic Spikes', 'Surf'] }).boxes.standIns = ['Surf']; },
  most: 60,
}];
