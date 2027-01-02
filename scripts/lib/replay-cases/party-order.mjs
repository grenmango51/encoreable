import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// Both uses call two unseen teammates. A strength that fits the
// opening hit can leave no roll for the next one after the heal.
// Keep the fielded sets fixed and replay with the guessed bench.
export default async ({ played, readOff, searchReplay }) => {
  // The first hit breaks the substitute and the last knocks the target
  // out. One measured hit gives every order the same score. Changing
  // the bench member behind the knockout still matters.
  const short = played('gen9nationaldex', [
    [{ species: 'Weavile', ability: 'Pressure', moves: ['Beat Up', 'Protect'] },
      { species: 'Kartana', ability: 'Beast Boost', moves: ['Swords Dance'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Protect'] },
      { species: 'Ditto', ability: 'Limber', moves: ['Transform'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Protect'] }],
    [{ species: 'Kadabra', ability: 'Synchronize', moves: ['Calm Mind', 'Substitute'] }],
  ], ['team 125436', 'team 1'], [['move 2', 'move 2'], ['move 1', 'move 1']], 0);
  assert(short.observed.includes('|-hitcount|p2: Kadabra|3'));
  assert(short.observed.includes('|-end|p2a: Kadabra|Substitute'));
  const { built: replay } = await searchReplay({ ...short, known: [true, true], maxTrials: 16 });
  assert(replay.report.complete, JSON.stringify(replay.report.diffs[0]));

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
    const built = await reconstruct({ ...game, packedTeams });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
