import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Gluttony restores the missing Berry, but at the guessed Speed
  // Snorlax eats it before the other item is announced.
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Snorlax', item: 'Aguav Berry', ability: 'Gluttony', nature: 'Adamant', ivs: { spe: 0 }, evs: { hp: 252 }, moves: ['Curse'] }],
    [{ species: 'Tyranitar', item: 'Iron Ball', ability: 'Sand Stream', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Fling'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Hone Claws'] }],
  ], ['team 123', 'team 12'], [['switch 3, move 1', 'move 1 1, move 1']], 0, '1,2,3,4');
  const eaten = game.observed.indexOf('|-enditem|p1a: Snorlax|Aguav Berry|[eat]');
  assert(eaten > 0 && game.observed[eaten - 1].startsWith('|-enditem|p2a: Tyranitar|'));
  const [ours] = readOff(game);
  Object.assign(ours[2], game.sets[0][2], { ability: 'Immunity', ivs: { spe: 31 } });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
