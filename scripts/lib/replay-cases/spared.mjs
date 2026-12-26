// Houndstone took nothing from the Sandstorm. Its Sand Rush spared it, not the guessed Safety Goggles, so it was free to
// hold the Choice Band that its Shadow Sneak needs.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Calm Mind', 'Thunderbolt'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', evs: { hp: 252 }, moves: ['Protect', 'Stealth Rock'] },
      { species: 'Houndstone', ability: 'Sand Rush', nature: 'Adamant', item: 'Choice Band', evs: { atk: 252, spe: 252 }, moves: ['Shadow Sneak', 'Poltergeist'] }],
  ],
  lead: ['team 1', 'team 12'],
  choices: [['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'move 1']],
  guess: ([, [, houndstone]]) => { Object.assign(houndstone, { ability: 'Fluffy', item: 'Safety Goggles' }); },
  most: 60,
}];
