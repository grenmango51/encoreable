import assert from 'node:assert/strict';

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

// Neither sleeper prints its move. The known side has no earlier
// priority to try. The hidden one could still have chosen Counter.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Belly Drum', 'Rest', 'Body Slam', 'Earthquake'] }],
    [{ species: 'Poliwrath', ability: 'Water Absorb', item: 'Leftovers', moves: ['Belly Drum', 'Rest', 'Counter'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 3']], 0);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|cant|')), ['|cant|p1a: Snorlax|slp', '|cant|p2a: Poliwrath|slp']);
  const sets = readOff(game);
  sets[0] = game.sets[0];
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 10 });
  assert(built.report.complete);
};
