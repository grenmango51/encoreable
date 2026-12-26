// The Z-Move came from Shadow Claw, which never showed. From the Shadow Sneak that did, no spreads print both that hit and the
// Shadow Sneak after it, though either alone fits: the other base only fits with other stats as well.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Volcarona', ability: 'Flame Body', nature: 'Modest', evs: { hp: 252, def: 252 }, moves: ['Quiver Dance', 'Morning Sun'] }],
    [{ species: 'Aegislash', ability: 'Stance Change', item: 'Ghostium Z', nature: 'Serious', evs: { hp: 252 }, moves: ['Shadow Sneak', 'Shadow Claw'] }],
  ],
  lead: ['team 1', 'team 1'],
  choices: [['move 1', 'move 2 zmove'], ['move 1', 'move 1']],
  guess: ([, [aegislash]]) => { aegislash.evs = { hp: 4, atk: 252, def: 0, spa: 0, spd: 0, spe: 252 }; aegislash.moves = ['Shadow Sneak']; },
  most: 300,
}];
