// The recoil off both hits of a Mega Kangaskhan says what the two rolls came to, also where both teams
// are given and nothing but the dice is open. Tied to the second hit alone, no rolls fit the log.
export const battles = ({ bench, spare }) => ['5,2,3,4', '7,2,3,4'].map(seed => ({
  formatid: 'gen9championsbssregmd', known: true,
  teams: [
    [{ species: 'Kangaskhan', item: 'Kangaskhanite', ability: 'Scrappy', moves: ['Double-Edge'], evs: { hp: 32 } }, ...bench, spare],
    [{ species: 'Slowbro', item: 'Life Orb', ability: 'Own Tempo', nature: 'Bold', moves: ['Psychic'], evs: { hp: 32, def: 32 } }, ...bench, spare],
  ],
  lead: ['team 123', 'team 123'], choices: [['move 1 mega', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']], seed,
  most: 2,
}));
