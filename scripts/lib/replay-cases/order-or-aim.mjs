// A line that parts for two reasons at once: whom a spread move names first, and who acts first. Another ability than the guessed
// one brings the order back, and the first that does gives itself away as its holder enters, so the next one has to be tried too.
export const battles = ({ bench, spare }) => [2, 6, 8].map(seed => ({
  formatid: 'gen9championsdoublesou', lead: ['team 1234', 'team 1234'], seed: `1,2,3,${seed}`, maxTrials: 12, most: 4,
  teams: [
    [{ species: 'Charizard', ability: 'Blaze', evs: { spe: 32 }, moves: ['Heat Wave', 'Protect'] }, spare, { species: 'Grimmsnarl', ability: 'Pickpocket', evs: { hp: 32 }, moves: ['Reflect', 'Light Screen'] }, ...bench.filter(x => x.species !== 'Charizard')],
    [{ species: 'Pelipper', ability: 'Keen Eye', item: 'Leftovers', evs: { hp: 32 }, moves: ['Roost', 'Protect'] }, { species: 'Milotic', ability: 'Marvel Scale', item: 'Sitrus Berry', evs: { hp: 32 }, moves: ['Recover', 'Protect'] }, spare, ...bench.slice(0, 3)],
  ],
  choices: [['move 1, switch 3', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1'], ['move 1, move 2', 'move 1, move 1']],
  guess: sets => { sets[0].find(x => x.species === 'Grimmsnarl').ability = 'Prankster'; },
}));
