/**
 * A move makes one Attack of those of two, and another one Defence: what is dealt from then on goes by the
 * investments of both, which the move's own callback adds up again for other ones.
 */
export const battles = ['9,2,3,4', '23,2,3,4'].map(seed => ({
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Shuckle', ability: 'Sturdy', item: 'Leftovers', moves: ['Guard Split', 'Power Split', 'Rest', 'Protect'], nature: 'Bold', evs: { hp: 252, def: 252 } }],
    [{ species: 'Garchomp', ability: 'Rough Skin', item: 'Leftovers', moves: ['Earthquake', 'Swords Dance'], nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 2', 'move 2'], ['move 1', 'move 1'], ['move 3', 'move 1'], ['move 3', 'move 1']], channel: 0, seed,
  guess: ([, [garchomp]]) => Object.assign(garchomp, { nature: 'Jolly', evs: { hp: 252, spe: 252 } }), maxTrials: 2,
}));
