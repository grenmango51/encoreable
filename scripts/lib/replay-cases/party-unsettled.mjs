// The hits of a Beat Up only say about which order its party stands in. Where no rolls lead through
// all hits under the likeliest one, the next orders are tried.
export const battles = [1, 3, 13, 16].map(n => ({
  formatid: 'gen9ou', known: true,
  teams: [
    [{ species: 'Maushold', ability: 'Friend Guard', moves: ['Beat Up'], evs: { atk: 64 } },
      { species: 'Arcanine-Hisui', ability: 'Rock Head', moves: ['Protect'] }, { species: 'Scizor', ability: 'Technician', moves: ['Protect'] },
      { species: 'Breloom', ability: 'Technician', moves: ['Protect'] }, { species: 'Pyroar', ability: 'Moxie', moves: ['Protect'] }, { species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect'] }],
    [{ species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'], evs: { hp: 252 } }],
  ],
  lead: ['team 153264', 'team 1'], choices: Array(4).fill(['move 1', 'move 1']), seed: `${n},5,6,7`, most: 6,
}));
