// One that only struggles on the turn its move ran out was kept to that move by what it holds since it first used it, which
// no line says. Showdown refuses the choice many turns after the lock began.
export const battles = ({ bench, spare }) => [{
  formatid: 'gen9championsbssregmd', lead: ['team 123', 'team 123'], maxTrials: 12, most: 6,
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', item: 'Choice Scarf', evs: { hp: 32 }, moves: ['Draco Meteor', 'Earthquake', 'Stealth Rock', 'Fire Blast'] }, spare, ...bench],
    [{ species: 'Sylveon', ability: 'Cute Charm', item: 'Leftovers', evs: { hp: 32 }, moves: ['Calm Mind', 'Protect'] }, spare, ...bench],
  ],
  choices: [...Array.from({ length: 9 }, () => ['move 1', 'move 1']), ['switch 2', 'move 1'], ['switch 2', 'move 1'], ['move 2', 'move 1']],
  guess: sets => { sets[0][0].item = 'Rocky Helmet'; },
}];
