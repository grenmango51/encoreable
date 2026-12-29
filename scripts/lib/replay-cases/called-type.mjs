import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@+assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'] },
      { species: 'Ursaring', ability: 'Guts', moves: ['Hidden Power Dark'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [], 0);
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0], { moves: ['Assist', 'Hidden Power Ghost'], ivs: undefined });
  ours[0].boxes.standIns = ['Hidden Power Ghost'];
  const result = await searchReplay({ ...game, sets: [[ours[0], game.sets[0][1]], game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // The caller's IVs determine the type. The teammate that supplied
  // the move can have either type without changing a single hit.
  const call = (ivs, type) => played('gen3ou@@@+assist', [
    [{ species: 'Delcatty', ability: 'Cute Charm', moves: ['Assist'], ivs },
      { species: 'Ursaring', ability: 'Guts', moves: ['Hidden Power ' + type] }],
    [{ species: 'Swampert', ability: 'Torrent', moves: ['Curse'] }],
  ], ['move 1', 'move 1'], [], 2);
  const grass = { hp: 30, atk: 31, def: 30, spa: 30, spd: 31, spe: 31 };
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  const strong = call(grass, 'Dark'), neutral = call({}, 'Grass');
  assert.deepEqual(visible(strong), visible(call(grass, 'Grass')));
  for (const [g, real, other] of [[strong, grass, {}], [neutral, {}, grass]]) {
    assert.equal(g.observed.includes('|-supereffective|p2a: Swampert'), g === strong);
    const reading = await inferSpreads({ ...g, known: [false, true] });
    assert(reading.complete);
    const user = reading.knowledge.get('p1:0'), set = g.sets[0][0];
    assert(acceptsEVs(user, set.evs, set.nature, real));
    assert(!acceptsEVs(user, set.evs, set.nature, other));
    assert.equal(reading.knowledge.get('p1:1').ivClasses, undefined);
  }
};
