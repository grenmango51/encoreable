// The first two hits fit a small maximum on the target. It heals
// to full before the third hit, but the recoil needs a larger
// maximum and a different fit for the first attacker's power.
export const battles = [{
  formatid: 'gen9ou', seed: '1,2,3,7', maxTrials: 15,
  teams: [
    [{ species: 'Dragalge', ability: 'Poison Point', item: 'Dragon Fang', nature: 'Modest',
       evs: { spa: 92 }, moves: ['Dragon Pulse'] },
     { species: 'Staraptor', ability: 'Intimidate', nature: 'Adamant',
       evs: { hp: 252, atk: 252, spe: 4 }, moves: ['Brave Bird'] }],
    [{ species: 'Slowbro', ability: 'Oblivious', nature: 'Bold',
       evs: { hp: 252, def: 108, spd: 148 }, moves: ['Slack Off', 'Iron Defense'] }],
  ],
  lead: ['team 12', 'team 1'],
  choices: [['move 1', 'move 2'], ['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 2']],
  guess([[attacker, user], [target]]) {
    attacker.item = 'Assault Vest';
    attacker.ability = 'Adaptability';
    attacker.evs = { spa: 0 };
    target.item = user.item = '';
    target.evs = { hp: 0, def: 252, spd: 252 };
  },
}];
