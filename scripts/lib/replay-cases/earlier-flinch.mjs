import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Rain Dance goes first, but the same ability puts every guessed
  // move before Dragon Dance on the turn Murkrow flinched.
  const game = played('gen9doublesou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Murkrow', item: 'Air Balloon', ability: 'Prankster', moves: ['Foul Play', 'Rain Dance'] }],
    [{ species: 'Salazzle', ability: 'Corrosion', moves: ['Fake Out', 'Nasty Plot'] },
      { species: 'Dragapult', ability: 'Infiltrator', evs: { spe: 252 }, moves: ['Dragon Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 1', 'move 1 2, move 1'], ['move 1, move 2', 'move 2, move 1']], 0);
  assert(game.observed.includes('|cant|p1b: Murkrow|flinch'));
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0]);
  const guesses = ['Tailwind', 'Haze', 'Taunt'];
  Object.assign(ours[1], game.sets[0][1], { moves: ['Rain Dance', ...guesses], ability: 'Insomnia' });
  ours[1].boxes.standIns = guesses;
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
