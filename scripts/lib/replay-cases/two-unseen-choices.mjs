// Both sleepers chose to protect themselves, which the log shows of neither. To say so of the slower one alone puts it
// ahead of the other, and of the other alone changes nothing: only both choices together give the order shown.
export const battles = [1, 4].map(seed => ({
  formatid: 'gen9doublesou',
  known: true,
  teams: [
    [
      { species: 'Amoonguss', ability: 'Regenerator', nature: 'Bold', evs: { hp: 252 }, moves: ['Spore', 'Protect'] },
      { species: 'Raging Bolt', ability: 'Protosynthesis', evs: { hp: 252 }, moves: ['Thunderbolt', 'Calm Mind'] },
    ],
    [
      { species: 'Chien-Pao', ability: 'Sword of Ruin', evs: { hp: 252, spe: 252 }, moves: ['Sacred Sword', 'Brick Break', 'Ice Spinner', 'Protect'] },
      { species: 'Toxapex', ability: 'Merciless', evs: { hp: 252, spd: 252 }, moves: ['Toxic', 'Recover', 'Chilling Water', 'Baneful Bunker'] },
    ],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 2', 'move 1 1, move 2'], ['move 1 2, move 2', 'move 1 1, move 3 1'], ['move 1 1, move 1 2', 'move 4, move 4']],
  seed: `${seed},5,6,7`,
  maxTrials: 4,
  probes: 32,
}));
