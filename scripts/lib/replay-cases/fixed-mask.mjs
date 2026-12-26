// Porygon2 takes less than any spread lets it. Ogerpon without its mask would explain that as well as an Eviolite does,
// but it cannot be in this forme without the mask, which no guess may take away.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Ogerpon-Hearthflame', item: 'Hearthflame Mask', ability: 'Mold Breaker', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Ivy Cudgel', 'Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Rock Tomb', 'Protect'] }],
    [{ species: 'Porygon2', item: 'Eviolite', ability: 'Download', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Tri Attack', 'Protect'] },
      { species: 'Blissey', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Calm Mind'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 2', 'move 1 1, move 1'], ['move 1 1, move 1 1', 'move 1 1, move 2'], ['move 1 1, move 1 1', 'move 1 1, move 1']],
  guess: ([[ogerpon], [porygon]]) => {
    ogerpon.evs = { hp: 252, atk: 0, def: 0, spa: 0, spd: 4, spe: 252 };
    porygon.evs = { hp: 0, atk: 0, def: 0, spa: 252, spd: 252, spe: 0 };
    porygon.item = 'Choice Specs';
  },
  most: 300,
}];
