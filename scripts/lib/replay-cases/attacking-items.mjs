// A later heal asks for another maximum. The two attackers have both been guessed to hold items
// that change the hits before it.
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Reuniclus', ability: 'Regenerator', moves: ['Calm Mind'], item: 'Leftovers', evs: { hp: 252, def: 252 } }],
    [{ species: 'Mimikyu', ability: 'Disguise', moves: ['Shadow Sneak'] }, { species: 'Ceruledge', ability: 'Flash Fire', moves: ['Shadow Sneak'] }],
  ], lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']],
  guess: ([[reuniclus], [mimikyu, ceruledge]]) => { mimikyu.item = ceruledge.item = 'Expert Belt'; reuniclus.evs = { ...reuniclus.evs, hp: 0, spd: 252 }; }, maxTrials: 30,
}];
