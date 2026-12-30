// The trap is a secondary even though it prints as an activation.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 4,
  teams: [
    [{ species: 'Decidueye', ability: 'Overgrow', evs: { atk: 252 }, moves: ['Spirit Shackle'] },
     { species: 'Amoonguss', ability: 'Regenerator', moves: ['Protect'] }],
    [{ species: 'Gligar', ability: 'Hyper Cutter', evs: { hp: 252 }, item: 'Covert Cloak', moves: ['Toxic Spikes'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1, move 1']],
  guess([, [holder]]) { holder.item = ''; },
}];
