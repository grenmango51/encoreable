// The lead switched out at once. Its disguise is needed to explain
// the missing ability line, then a later entrance needs another item.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Shadow Ball'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] },
      { species: 'Ting-Lu', ability: 'Vessel of Ruin', item: 'Heavy-Duty Boots', moves: ['Protect'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Protect'] }],
    [{ species: 'Clefable', ability: 'Magic Guard', moves: ['Stealth Rock', 'Protect'] }],
  ],
  lead: ['team 1234', 'team 1'],
  choices: [['switch 2', 'move 1'], ['switch 3', 'move 2']],
  guess: sets => { sets[0].find(x => x.species === 'Ting-Lu').item = 'Leftovers'; },
  maxTrials: 100,
}];
