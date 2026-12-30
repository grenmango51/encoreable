// The guessed item puts Intimidate before Mold Breaker, but lets
// the secondary through. The real holder is fast without it.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 6,
  teams: [
    [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Covert Cloak', evs: { hp: 252, spe: 100 }, moves: ['Stealth Rock'] },
     { species: 'Amoonguss', ability: 'Regenerator', moves: ['Protect'] }],
    [{ species: 'Decidueye', ability: 'Overgrow', evs: { atk: 252 }, moves: ['Spirit Shackle'] },
     { species: 'Tinkaton', ability: 'Mold Breaker', moves: ['Protect'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1 1, move 1']],
  guess([[holder]]) { holder.item = 'Choice Scarf'; },
}];
