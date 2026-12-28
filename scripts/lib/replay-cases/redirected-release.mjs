// The charge didn't say where the player aimed. A redirection on
// release says it was somewhere other than the recorded destination.
export const battles = [{
  formatid: 'gen9doublesou@@@+pokemon:archaludon',
  teams: [
    [{ species: 'Archaludon', ability: 'Stamina', moves: ['Electro Shot'] },
      { species: 'Amoonguss', ability: 'Regenerator', moves: ['Growth'] }],
    [{ species: 'Pikachu', ability: 'Lightning Rod', moves: ['Nasty Plot', 'Protect'] },
      { species: 'Orthworm', ability: 'Earth Eater', moves: ['Iron Defense'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 2, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 2, move 1']],
  maxTrials: 1, probes: 12,
}];
