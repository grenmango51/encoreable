// A spread move breaks one's Disguise and brings another to its berry. Which comes first goes by their Speeds, though the
// line about the Disguise names only the forme. Nothing else shows which of the two is faster.
export const battles = ({ bench }) => [{
  formatid: 'gen9championsdoublesou', lead: ['team 1234', 'team 1234'],
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', moves: ['Earthquake'], evs: { atk: 32 } }, { species: 'Mimikyu', ability: 'Disguise', moves: ['Trick Room'], evs: { hp: 32 } }, ...bench],
    [{ species: 'Medicham', ability: 'Telepathy', item: 'Sitrus Berry', moves: ['Bullet Punch'], evs: { hp: 32, spe: 32 } }, { species: 'Corviknight', ability: 'Pressure', moves: ['Roost'], evs: { hp: 32 } }, ...bench],
  ],
  choices: [['move 1, move 1', 'move 1 1, move 1']],
  guess([, [holder]]) { holder.evs = { hp: 32 }; },
  maxTrials: 6, most: 2,
}];
