// The flinch needs both an earlier action and another ability.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 10,
  teams: [
    [{ species: 'Scrafty', ability: 'Intimidate', moves: ['Fake Out'] },
     { species: 'Mew', ability: 'Synchronize', moves: ['Dragon Dance'], evs: { spe: 4 } }],
    [{ species: 'Vivillon', ability: 'Compound Eyes', moves: ['Bug Bite'], evs: { spe: 252 } },
     { species: 'Froslass', ability: 'Cursed Body', nature: 'Timid', evs: { spe: 252 }, moves: ['Spikes'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1 1, move 1']],
  guess([[, mew], [target]]) {
    mew.evs = { spe: 252 };
    target.evs = {};
    target.ability = 'Shield Dust';
  },
}];
