// One die decides whether Effect Spore does anything and which status it is, so its two ends do not show all it can do.
// Here it also lies behind what the guessed item printed.
export const battles = ({ spare, bench }) => [3, 20, 26, 32].map(n => ({
  formatid: 'gen9championsbssregmd', lead: ['team 123', 'team 123'], seed: `1,2,3,${n}`,
  teams: [
    [{ species: 'Vileplume', ability: 'Effect Spore', moves: ['Moonlight'], evs: { hp: 32, def: 32 } }, spare, ...bench],
    [{ species: 'Scizor', ability: 'Light Metal', item: 'Leftovers', moves: ['Bullet Punch'], evs: { hp: 32 } }, spare, ...bench],
  ],
  choices: Array(2).fill(['move 1', 'move 1']),
  guess([[holder]]) { holder.item = 'Rocky Helmet'; }, maxTrials: 8,
}));
