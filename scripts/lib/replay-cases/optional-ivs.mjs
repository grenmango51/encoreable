import assert from 'node:assert/strict';

export const battles = [{
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Dragonite', gender: 'F', ability: 'Inner Focus', moves: ['Dragon Dance'], item: 'Leftovers' }],
    [{ species: 'Dusclops', gender: 'M', ability: 'Pressure', moves: ['Pain Split'] }],
  ],
  lead: ['move 1', 'move 1'], choices: [],
  guess([[set]]) {
    set.moves.push('Hidden Power Flying');
    set.boxes.standIns = ['Hidden Power Flying'];
  },
  maxTrials: 3,
}];

export default async ({ played, readOff, searchReplay }) => {
  // The guessed move costs an Attack IV. Keeping the original
  // Jolly spread without that move lets the first hit match.
  const game = played('gen3ou', [
    [{ species: 'Aerodactyl', gender: 'M', item: 'Choice Band', ability: 'Rock Head',
      moves: ['Double-Edge'], nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } }],
    [{ species: 'Salamence', gender: 'F', item: 'Leftovers', ability: 'Intimidate',
      moves: ['Dragon Dance', 'Hidden Power Flying'], nature: 'Adamant', evs: { hp: 4, atk: 252, spe: 252 } }],
  ], ['move 1', 'move 1'], [], 2, '1,2,3,2');
  const hidden = readOff(game)[0];
  const { item, ability, nature, evs } = game.sets[0][0];
  Object.assign(hidden[0], { item, ability, nature, evs, moves: ['Double-Edge', 'Hidden Power Flying'] });
  hidden[0].boxes.standIns = ['Hidden Power Flying'];
  const { built } = await searchReplay({ ...game, battleDate: '2026-12-07', sets: [hidden, game.sets[1]], known: [false, true], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
