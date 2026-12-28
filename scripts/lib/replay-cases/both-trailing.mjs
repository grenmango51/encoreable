// Revealing the second foe ahead of Gyarados points to a second unseen item.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 14,
  teams: [
    [{ species: 'Salamence', item: 'Life Orb', ability: 'Intimidate', nature: 'Jolly', evs: { spe: 252 }, moves: ['Tailwind', 'Protect'] },
      { species: 'Gyarados', item: 'Focus Sash', ability: 'Intimidate', nature: 'Jolly', evs: { spe: 252 }, moves: ['Dragon Dance'] }],
    [{ species: 'Furret', item: 'Lagging Tail', ability: 'Frisk', nature: 'Relaxed', evs: { hp: 252 }, moves: ['Follow Me', 'Coil'] },
      { species: 'Comfey', item: 'Lagging Tail', ability: 'Triage', nature: 'Timid', evs: { spe: 252 }, moves: ['Trick Room', 'Calm Mind'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 2']],
  guess: sets => {
    for (const foe of sets[1]) foe.item = '';
  },
}];
