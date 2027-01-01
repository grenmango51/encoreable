// Endeavor reaches only a target with more HP than its user has. Both show the same percentage here, so whether it
// reaches says which rolls led there, and that is all that says it: in the first battle it does not, in the second it does.
const rat = { species: 'Raticate', ability: 'Guts', moves: ['Endeavor', 'Tackle', 'Focus Energy'] };
export const battles = [8, 32].map(n => ({
  formatid: 'gen9nationaldex', known: true, lead: ['team 1', 'team 1'], teams: [[rat], [rat]], seed: `sodium,${String(n).padStart(32, '0')}`,
  choices: [['move 2', 'move 2'], ['move 2', 'move 2'], ['move 1', 'move 3']], maxTrials: 12,
}));
