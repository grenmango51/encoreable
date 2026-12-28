import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// Both uses call two unseen teammates. A strength that fits the
// opening hit can leave no roll for the next one after the heal.
// Keep the fielded sets fixed and replay with the guessed bench.
export default async ({ played, readOff }) => {
  const same = played('gen3ou', [
    [{ species: 'Dugtrio', ability: 'Arena Trap', moves: ['Beat Up'] },
      { species: 'Heracross', ability: 'Swarm', moves: ['Protect'] },
      { species: 'Aerodactyl', ability: 'Pressure', moves: ['Protect'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', evs: { hp: 72 }, moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0, '1,2,3,16');

  // The first target leaves many strengths tied. On the second,
  // the critical hit distinguishes them before the shortlist fills.
  const switched = played('gen3ou', [
    [{ species: 'Charizard', gender: 'M', ability: 'Blaze', moves: ['Beat Up'] },
      { species: 'Magneton', ability: 'Magnet Pull', moves: ['Protect'] },
      { species: 'Skarmory', gender: 'M', ability: 'Keen Eye', moves: ['Protect'] }],
    [{ species: 'Dusclops', gender: 'F', ability: 'Pressure', moves: ['Calm Mind'] },
      { species: 'Blissey', ability: 'Natural Cure', evs: { hp: 104 }, moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [['move 1', 'switch 2']], 0, '1,2,3,8');
  assert(switched.observed.includes('|-crit|p2a: Blissey'));
  for (const game of [same, switched]) {
    const bench = readOff(game)[0].slice(1);
    assert(bench.every(set => set.boxes.species === 'assumed'));
    const packedTeams = [Teams.pack([game.sets[0][0], ...bench]), Teams.pack(game.sets[1])];
    const built = await reconstruct({ ...game, packedTeams, maxDieBacktracks: 30, maxBacktracks: 30 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
