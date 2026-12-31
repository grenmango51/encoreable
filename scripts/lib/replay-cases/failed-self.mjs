// One foe fainted without revealing its action. The user's own
// ability explains why the move failed, regardless of that action.
const mon = (species, ability, move, level = 100) => ({ species, ability, moves: [move], level, evs: { spa: 252, spe: 252 } });

export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 12,
  teams: [
    [mon('Ninetales', 'Drought', 'Flamethrower'), mon('Meganium', 'Leaf Guard', 'Rest')],
    [mon('Mamoswine', 'Thick Fat', 'Tackle', 35), mon('Dragapult', 'Clear Body', 'Shadow Ball')],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 1', 'move 1 2, move 1 2']],
  guess([[, user]]) { user.ability = 'Overgrow'; },
}];
