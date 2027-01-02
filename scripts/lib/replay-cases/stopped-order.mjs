// Both flinch, so neither choice shows. After the Speed boost only a late one of the
// second slot lets them flinch in the order the replay has.
export const battles = ({ bench }) => {
  const team = pair => [...pair, ...bench].map(set => ({ ...set, gender: 'M', evs: { hp: 32 } }));
  return [true, false].map(known => ({ formatid: 'gen9championsdoublesou', known, most: known ? 4 : 8, channel: 2, teams: [
    team([
      { species: 'Kingambit', ability: 'Pressure', moves: ['Kowtow Cleave', 'Poison Jab', 'Stone Edge', 'Iron Head'] },
      { species: 'Armarouge', ability: 'Weak Armor', moves: ['Wide Guard', 'Aura Sphere', 'Expanding Force', 'Trick Room'] },
    ]),
    team([
      { species: 'Sneasler', ability: 'Unburden', moves: ['Rock Slide'] },
      { species: 'Volcarona', ability: 'Flame Body', moves: ['Quiver Dance'] },
    ]),
  ], lead: ['team 123456', 'team 123456'], choices: [['move 3 +2, move 4', 'move 1, switch 3']], seed: '1,2,3,91' }));
};
