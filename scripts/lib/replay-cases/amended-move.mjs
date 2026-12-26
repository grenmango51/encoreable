import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff, spare, bench }) => {
  // Avoid ties even on the bench. An extra die at preview can cause
  // a separate sweep of the lookups before the move.
  const back = (species, ability) => ({ species, ability, moves: ['Protect'], evs: { hp: 32 } });
  const game = (user, target) => played('gen9championsou', [
    [{ ...back('Whimsicott', user), moves: ['Fake Tears'] }, spare, ...bench],
    [{ ...back('Farigiraf', target), moves: ['Trick Room'] }, back('Torkoal', 'White Smoke'),
      back('Politoed', 'Water Absorb'), back('Pelipper', 'Keen Eye'), back('Slowbro', 'Own Tempo'), back('Gengar', 'Cursed Body')],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1']], 0);
  const real = game('Infiltrator', 'Armor Tail'), other = game('Prankster', 'Cud Chew');
  assert(verifiedReplay(real.observed, other.observed).match);
  for (const knownUser of [false, true]) {
    const sets = readOff(other);
    // Start from the second witness. Only the two lead abilities
    // are in question, then only the target's.
    for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
      Object.assign(set, other.sets[s][i]);
      set.boxes.item = 'read';
      if (i || (!s && knownUser)) set.boxes.ability = 'read';
    }
    const result = await inferSpreads({ ...other, sets, known: [false, false], maxTrials: 10 });
    assert(result.complete);
    assert.equal(result.equipment.get('p2:0').abilities.includes('Armor Tail'), !knownUser);
  }
};
