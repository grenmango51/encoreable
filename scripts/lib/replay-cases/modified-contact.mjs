const common = extra => ({
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Melmetal', ability: 'Iron Fist', item: 'Punching Glove', nature: 'Adamant', evs: { atk: 252 }, moves: ['Thunder Punch', ...extra] },
     { species: 'Blaziken', ability: 'Blaze', moves: ['Flamethrower'] }],
    [{ species: 'Samurott-Hisui', ability: 'Sharpness', moves: ['Ceaseless Edge'] },
     { species: 'Ferrothorn', ability: 'Iron Barbs', nature: 'Relaxed', evs: { def: 252, hp: 252 }, moves: ['Knock Off'] }],
  ],
  lead: ['team 12', 'team 12'],
  maxTrials: 24,
});
export const battles = [{
  ...common(['Superpower']),
  // Suppressing the contact leaves a guessed heal at the same line.
  choices: [['move 1', 'switch 2']],
  guess([[user], [, target]]) {
    user.item = 'Assault Vest';
    user.evs = { hp: 252 };
    target.item = 'Leftovers';
  },
}, {
  ...common([]),
  // The guessed ability stays silent until the second entrance.
  choices: [['move 1', 'switch 2'], ['switch 2', 'switch 2'], ['move 1', 'switch 2']],
  guess([[user], [, target]]) {
    user.item = 'Assault Vest';
    target.ability = 'Anticipation';
    target.item = '';
  },
}];
