// Two Pokemon trap each other on different turns. How long the first one is held was drawn on
// the turn its own trap began, not on the later one that the other's did.
const pex = (moves, spe) => [{ species: 'Toxapex', ability: 'Regenerator', item: 'Leftovers', moves, evs: { hp: 252, spd: 252, spe } }];
export const battles = ['7919,39193,1,9', '47514,38550,6,9'].map(seed => ({
  formatid: 'gen9ou', known: true,
  teams: [pex(['Infestation', 'Recover'], 4), pex(['Infestation', 'Recover'], 0)],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 2'], ['move 2', 'move 2'], ['move 2', 'move 1'], ...Array(5).fill(['move 2', 'move 2'])], seed,
  most: 4,
}));
