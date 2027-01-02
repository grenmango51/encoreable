// Calculating a hit advances a volatile. Showdown is asked more than once what other items do
// to it, and no question may strengthen that hit or a later one.
export const battles = [{
  formatid: 'gen3ou', teams: [
    [{ species: 'Wailord', ability: 'Water Veil', item: 'Choice Band', moves: ['Rollout'] }],
    [{ species: 'Swampert', ability: 'Torrent', moves: ['Growl'] }],
  ], lead: ['move 1', 'move 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 1']],
  guess: ([[wailord]]) => { wailord.item = ''; }, maxTrials: 12,
}];
