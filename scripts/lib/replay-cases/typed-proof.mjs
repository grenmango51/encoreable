import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSets, evSummary } from '../inference/evs.mjs';

export default async ({ played }) => {
  const match = (atk, hp = 30) => played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Grass'],
      ivs: { hp, atk, def: 30, spa: 30, spd: 31, spe: 31 } }],
    [{ species: 'Swampert', ability: 'Torrent', moves: ['Protect', 'Curse'] }],
  ], ['move 1', 'move 2'], [], 2);
  const game = match(31);
  assert(game.observed.includes('|-supereffective|p2a: Swampert'));
  const result = await inferSpreads({ ...game, known: [false, true] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p1:0')));
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  // More than one IV spread gives the same attack. Its displayed
  // effectiveness still rules out others at the same investment.
  for (const other of [game, match(3), match(31, 31)]) {
    const set = other.sets[0][0];
    assert.deepEqual(visible(other), visible(game));
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs));
    assert(!acceptsEVs(kn, set.evs, set.nature, { ...set.ivs, spd: 30 }));
  }
  // The combinations matter too. No individual Attack, Defence
  // or HP IV was fixed. Count each compatible class once.
  const set = game.sets[0][0];
  const broad = { ...kn, ivClasses: undefined };
  assert(acceptsEVs(broad, set.evs, set.nature, {}));
  assert(!acceptsEVs(kn, set.evs, set.nature, {}));
  const fraction = evSets(kn) / evSets(broad);
  assert(fraction > 0 && fraction < 0.25);
  assert(Math.abs(fraction - kn.ivClasses.length / 64) < 1e-10);
  assert.equal(evSummary(kn).spreads, evSummary(broad).spreads);

  // A changed target type can reverse the answer entirely.
  const changed = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility', 'Hidden Power Fire'] }],
    [{ species: 'Porygon2', ability: 'Trace', moves: ['Conversion', 'Ice Beam', 'Recover'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 3']], 2);
  assert(changed.observed.some(l => l.includes('|typechange|')));
  const again = await inferSpreads({ ...changed, known: [false, true] });
  assert(again.complete);
  assert.equal(again.knowledge.get('p1:0').ivClasses, undefined);

  const waived = played('gen3ou', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Foresight', 'Hidden Power Fighting'] }],
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Mean Look'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 2);
  assert(waived.observed.includes('|-resisted|p2a: Gengar'));
  const waivedResult = await inferSpreads({ ...waived, known: [false, true] });
  assert(waivedResult.complete);
  assert.equal(waivedResult.knowledge.get('p1:0').ivClasses, undefined);
};
