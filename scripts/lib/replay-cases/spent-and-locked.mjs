// One that only struggles on the turn its move ran out was kept to that move by what it holds since it first used it, which
// no line says. Showdown refuses the choice many turns after the lock began.
export const battles = ({ bench, spare }) => [
  [['Draco Meteor', 'Earthquake', 'Stealth Rock', 'Fire Blast'],
    [...Array.from({ length: 9 }, () => ['move 1', 'move 1']), ['switch 2', 'move 1'], ['switch 2', 'move 1'], ['move 2', 'move 1']]],
  // Where it has shown another move before, a trial without that item has one left to choose, and nothing is refused.
  [['Stealth Rock', 'Draco Meteor'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['switch 2', 'move 1'],
    ...Array.from({ length: 8 }, () => ['move 2', 'move 1']), ['move 1', 'move 1'], ['move 1', 'move 1']]],
].map(([moves, choices]) => ({
  formatid: 'gen9championsbssregmd', lead: ['team 123', 'team 123'], maxTrials: 12, most: 6, choices,
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', item: 'Choice Scarf', evs: { hp: 32 }, moves }, spare, ...bench],
    [{ species: 'Sylveon', ability: 'Cute Charm', item: 'Leftovers', evs: { hp: 32 }, moves: ['Calm Mind', 'Protect'] }, spare, ...bench],
  ],
  guess: sets => { sets[0][0].item = 'Rocky Helmet'; },
}));
