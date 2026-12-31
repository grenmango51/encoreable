// A tie takes a die that a clear order does not. Where the guess has the one and the replay the
// other, the same two still act in the same order, but every die after it has another number.
const blissey = (spe, moves) => ({ species: 'Blissey', ability: 'Natural Cure', moves, evs: { hp: 252, spe } });
const battle = (real, guess) => ({
  formatid: 'gen3ou', teams: [[blissey(4, ['Defense Curl'])], [blissey(real, ['Toxic'])]],
  lead: ['move 1', 'move 1'], choices: Array(4).fill(['move 1', 'move 1']),
  guess: ([, [user]]) => { user.evs = { ...user.evs, spe: guess }; }, maxTrials: 10,
});
export const battles = [battle(8, 4), battle(4, 8), battle(8, 0)];
