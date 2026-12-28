import assert from 'node:assert/strict';
import { evSummary, inferEVs, intersectEVs } from '../inference/evs.mjs';

export default async ({ played, searchReplay }) => {
  const play = (iv, nature, spe = 252) => played('gen9doublesou', [
    [{ species: 'Brute Bonnet', ability: 'Protosynthesis', moves: ['Spore'],
      nature, evs: { spe }, ivs: { def: iv, spd: iv } },
      { species: 'Whimsicott', ability: 'Prankster', moves: ['Sunny Day'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const game = play(25, 'Jolly');
  const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const read = battleDate => inferEVs({ ...game, battleDate, known: [false, false] }, replay, {
    fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
  });
  const result = await read('2026-03-01');
  assert(result.complete);
  assert(result.events.some(e => e.shown === 'spe'));
  assert.deepEqual(result.warnings, []);
  const rec = result.pokemon.find(p => p.id === 'p1:0');
  const earlier = await read('2022-11-25');
  const open = earlier.pokemon.find(p => p.id === 'p1:0');
  // The competing Defence at IV 6 wins under Serious, but not
  // with the favourable Speed of another nature.
  // The same Defence IV can be viable with one Speed investment
  // and lose the comparison within the same old group of 24 inputs.
  for (const [iv, nature, spe] of [[25, 'Jolly'], [26, 'Jolly'], [0, 'Serious'], [1, 'Serious'],
    [5, 'Serious'], [6, 'Serious'], [6, 'Jolly'], [18, 'Naive'],
    [4, 'Jolly', 168], [4, 'Jolly', 188], [20, 'Jolly', 220], [20, 'Jolly', 248]]) {
    const other = play(iv, nature, spe);
    const [set] = other.sets[0];
    const speed = other.observed.some(l => l.endsWith('|protosynthesisspe'));
    assert(open.contains(set.evs, set.nature, set.ivs));
    assert.equal(rec.contains(set.evs, set.nature, set.ivs), speed, iv + ' ' + nature);
  }

  // With the IVs fixed, directly count distinct investments across
  // natures. Several natures can be witnesses for the same vector.
  const kn = structuredClone(result.knowledge.get(rec.id));
  const ivs = { def: 4, spd: 4 };
  const speeds = [168, 188, 208, 220, 248, 252], defences = [0, 4, 12, 24, 48, 96];
  const pairs = {};
  for (const stat of ['hp', 'atk', 'def', 'spa', 'spd', 'spe']) {
    const row = pairs[stat] = Array(kn.cap + 1).fill(0);
    for (const ev of stat === 'spe' ? speeds : stat in ivs ? defences : [0]) row[ev] = 2 ** (ivs[stat] ?? 31);
  }
  intersectEVs(kn, { pairs, conditional: {} });
  let count = 0;
  for (const spe of speeds) for (const def of defences) for (const spd of defences) {
    if (rec.natures.some(nature => rec.contains({ spe, def, spd }, nature, ivs))) count++;
  }
  assert(count > 0 && count < speeds.length * defences.length ** 2);
  assert.equal(evSummary(kn).spreads, count);
};
