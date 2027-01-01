// Once its White Herb is gone this one would act first with Unburden. Either of its two other abilities explains that it
// does not, and both change nothing else there. One of them is announced as its holder comes in, which the log does not
// show and the turns asked again do not reach back to, so the other has to stay a candidate.
export const battles = ({ spare, bench }) => [{
  formatid: 'gen9championsbssregmd', lead: ['team 123', 'team 123'],
  teams: [
    [{ species: 'Talonflame', ability: 'Gale Wings', item: 'Leftovers', moves: ['Swords Dance'], nature: 'Jolly', evs: { spe: 32 } }, spare, ...bench],
    [{ species: 'Sneasler', ability: 'Poison Touch', item: 'White Herb', moves: ['Close Combat', 'Coaching'], evs: { hp: 32 } }, spare, ...bench],
  ],
  choices: [...Array(3).fill(['move 1', 'move 2']), ['move 1', 'move 1'], ['move 1', 'move 2']],
  guess([, [holder]]) { holder.ability = 'Unburden'; }, maxTrials: 6, seed: '1,2,3,6',
}];
