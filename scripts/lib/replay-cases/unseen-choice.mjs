// Scizor is faster, but asleep it comes after Quagsire: what it chose there goes last (Counter). The log never shows it, and
// the three moves it does show were taken for all it knows.
export const battles = [{
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Quagsire', ability: 'Damp', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Yawn', 'Earthquake', 'Protect'] }],
    [{ species: 'Scizor', ability: 'Swarm', nature: 'Adamant', evs: { hp: 252, spd: 252 }, moves: ['Substitute', 'Swords Dance', 'Agility', 'Counter'] }],
  ],
  lead: ['move 1', 'move 3'],
  choices: [['move 3', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 4'], ['move 2', 'move 4']],
  guess: ([, [scizor]]) => { scizor.moves = scizor.moves.filter(move => move !== 'Counter'); },
  maxTrials: 20,
}];
