import assert from 'node:assert/strict';

// A move that only works on one that holds something misses. Aimed at a guess that holds nothing it
// fails and names no target, where at the partner it would miss as the replay has it.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Dusknoir', ability: 'Pressure', item: 'Leftovers', moves: ['Poltergeist', 'Protect'] },
      { species: 'Blastoise', ability: 'Torrent', item: 'Leftovers', moves: ['Protect', 'Withdraw'] }],
    [{ species: 'Typhlosion', ability: 'Blaze', item: 'Choice Scarf', moves: ['Defense Curl', 'Protect'] },
      { species: 'Sinistcha', ability: 'Heatproof', item: 'Leftovers', moves: ['Calm Mind', 'Protect'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 2', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1']],
  seed: 'sodium,00000000000000000000000000000010',
  guess: sets => { sets[1][0].item = ''; },
  maxTrials: 6,
}];

export default async ({ played, readOff, parting }) => {
  const [{ formatid, teams, lead, choices, seed, guess }] = battles, game = played(formatid, teams, lead, choices, 0, seed), sets = readOff(game);
  assert(game.observed.includes('|move|p1a: Dusknoir|Poltergeist|p2a: Typhlosion|[miss]'));
  guess(sets);
  const { expected, actual } = await parting({ ...game, sets, known: [false, false] });
  assert.equal(expected, '|move|p1a: Dusknoir|Poltergeist|p2a: Typhlosion|[miss]');
  assert.equal(actual, '|move|p1a: Dusknoir|Poltergeist||[still]');
};
