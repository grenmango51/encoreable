// The damage of a hit with another item is asked for with dice that stand still. The dice a rebuild
// forces for the battle itself may not land on such a question, nor may the question use one up.
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Mamoswine', ability: 'Thick Fat', item: 'Soft Sand', moves: ['Earthquake'] }],
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish'], evs: { hp: 252, def: 252 } }],
  ], lead: ['team 1', 'team 1'], choices: Array(4).fill(['move 1', 'move 1']), channel: 2,
  guess: ([[mamoswine]]) => { mamoswine.item = 'Leftovers'; }, maxTrials: 12,
}];
