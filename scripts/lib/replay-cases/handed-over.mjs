// A Sticky Barb goes over to one that makes contact and holds nothing, and Showdown says nothing of it. The move that
// fails for it after its first holder has left and come back is mended on the turn on which the item went.
export const battles = [{
  formatid: 'gen9ou', lead: ['team 12', 'team 12'],
  teams: [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Calm Mind'] }, { species: 'Alomomola', ability: 'Healer', moves: ['Protect'] }],
    [{ species: 'Reuniclus', ability: 'Magic Guard', item: 'Focus Sash', moves: ['Fire Punch'] }, { species: 'Pecharunt', ability: 'Poison Puppeteer', item: 'Heavy-Duty Boots', moves: ['Poltergeist', 'Recover'] }],
  ],
  choices: [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 2'], ['switch 2', 'move 2'], ['move 1', 'move 1']],
  guess([, [holder]]) { Object.assign(holder, { item: '', ability: 'Magic Guard' }); }, maxTrials: 12,
}];
