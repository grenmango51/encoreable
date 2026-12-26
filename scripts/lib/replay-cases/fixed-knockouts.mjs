import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The cost and recovery print the same percentages at two maxima.
  // Showdown's fixed hit can reach only the lower one.
  const play = hp => played('gen3ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled', 'Seismic Toss'] }],
    [{ species: 'Snorlax', gender: 'M', ability: 'Immunity', level: 35, item: 'Leftovers',
      moves: ['Belly Drum', 'Amnesia'], evs: { hp, spe: 4 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 1);
  const game = play(112), survives = play(128);
  const displays = b => b.observed.filter(l => /^\|-(damage|heal)\|p2a/.test(l));
  assert.deepEqual(displays(game).slice(0, 2), displays(survives).slice(0, 2));
  assert(displays(game)[2].endsWith('0 fnt') && !displays(survives)[2].endsWith('0 fnt'));
  const result = await inferSpreads({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false] });
  assert(result.complete && !result.warnings.length);
  const target = result.pokemon.find(p => p.id === 'p2:0');
  const possible = ({ sets: [, [set]] }) => target.contains(set.evs, set.nature, { hp: 31 });
  assert(possible(game) && !possible(survives));
};
