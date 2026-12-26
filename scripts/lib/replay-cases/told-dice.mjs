// The guessed Iron Barbs hurt Tyrantrum late. Ferrothorn's Anticipation speaks of its guessed Close Combat on turn 1,
// so by itself it throws none of the later dice, and with both put right the guessed Rock Head still has to go.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Soft-Boiled'] },
      { species: 'Ferrothorn', ability: 'Anticipation', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Gyro Ball', 'Leech Seed'] }],
    [{ species: 'Tyrantrum', ability: 'Strong Jaw', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Earthquake', 'Head Smash', 'Dragon Dance'] }],
  ],
  lead: ['team 12', 'team 1'],
  choices: [['switch 2', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1'], ['move 1', 'move 2']],
  guess: ([[, ferrothorn], [tyrantrum]]) => {
    ferrothorn.ability = 'Iron Barbs';
    Object.assign(tyrantrum, { ability: 'Rock Head', moves: [...tyrantrum.moves, 'Close Combat'] }).boxes.standIns = ['Close Combat'];
  },
  seed: '2,2,3,4',
  maxTrials: 30,
}];
