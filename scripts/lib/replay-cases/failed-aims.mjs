// Four moves fail on one turn and none shows whom it was aimed at. At the
// other foe each of them would have worked.
const looker = (species, ability) => ({ species, ability, moves: ['Mean Look', 'Calm Mind'] });
export const battles = [{
  formatid: 'gen9doublesou',
  known: true,
  teams: [
    [looker('Gardevoir', 'Telepathy'), looker('Umbreon', 'Inner Focus')],
    [looker('Gothitelle', 'Competitive'), looker('Umbreon', 'Inner Focus')],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 2, move 2', 'move 1 2, move 2'], ['move 1 2, move 1 2', 'move 1 2, move 1 2']],
  maxTrials: 12,
}];
