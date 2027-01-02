// The second hit reads what the first donor left. The two donors
// then pay in succession, so every payment must fit one hidden HP
// history, including the values behind the earlier 66% display.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Leech Seed', 'Protect'], evs: { hp: 192 } },
      { species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Protect'] }],
    [{ species: 'Sylveon', ability: 'Cute Charm', moves: ['Calm Mind'], evs: { hp: 208 } },
      { species: 'Scizor', ability: 'Technician', moves: ['Agility'], evs: { hp: 200 } }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 1 -1', 'move 1, move 1'], ['move 1 2, move 1 -1', 'move 1, move 1'],
    ['move 2, move 2', 'move 1, move 1']],
  guess(sets) {
    for (const set of sets.flat()) set.evs.hp = 248;
  },
  maxTrials: 6, seed: '1,2,3,17207',
}];
