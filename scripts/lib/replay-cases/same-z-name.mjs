// Two of its moves become the same Z-Move, and here the one hits almost as hard as the other. Each line can come from
// either. Only the HP that all the later hits leave tells which it was.
export const battles = [10, 16].map(n => ({
  formatid: 'gen9nationaldex', known: true, lead: ['team 1', 'team 1'], seed: `sodium,${String(n).padStart(32, '0')}`,
  teams: [
    [{ species: 'Hawlucha', ability: 'Limber', item: 'Fightinium Z', nature: 'Bold', evs: { atk: 128, def: 252 }, moves: ['Close Combat', 'Body Press', 'Aerial Ace'] }],
    [{ species: 'Hippowdon', ability: 'Sand Force', evs: { hp: 252 }, moves: ['Amnesia'] }],
  ],
  choices: [['move 2 zmove', 'move 1'], ...Array(5).fill(['move 3', 'move 1'])], maxTrials: 12,
}));
