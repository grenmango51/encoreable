// Two rolls both leave 52% on turn one, but only one gives the observed 85% on return: what it
// healed on the bench says what it left with. There is no other die to change.
export const battles = [{ formatid: 'gen9ou', teams: [
  [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Mirror Coat'] }, { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
  [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Close Combat', 'Stealth Rock'], evs: { atk: 252 } }],
], lead: ['team 12', 'team 1'], choices: [['move 1', 'move 1'], ['switch 2', 'move 2'], ...Array(4).fill(['move 1', 'move 2']), ['switch 2', 'move 2']],
seed: '1,2,3,2', most: 3 }];
