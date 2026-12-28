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

  // A neutral hit has the same compatible IVs when it is critical,
  // when a Substitute absorbs it and when the Substitute breaks.
  let neutral;
  for (const [first, frail, seed, line] of [
    ['Substitute', false, 1, '|-activate|p2a: Swampert|Substitute|[damage]'],
    ['Substitute', true, 1, '|-end|p2a: Swampert|Substitute'],
    ['Curse', true, 5, '|-crit|p2a: Swampert'],
  ]) {
    const hit = played('gen3ou', [
      [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility', 'Hidden Power Ice'], nature: frail ? 'Modest' : 'Serious', evs: { spa: 252 } }],
      [{ species: 'Swampert', ability: 'Torrent', moves: [first, 'Surf'],
        ...(frail && { evs: { def: 252 }, nature: 'Naughty', ivs: { spd: 0 } }) }],
    ], ['move 1', 'move 1'], [['move 2', 'move 2']], 2, '1,2,3,' + seed);
    assert.equal(hit.observed[hit.observed.findIndex(l => l.includes('|Hidden Power|')) + 1], line);
    const reading = await inferSpreads({ ...hit, known: [false, true] });
    assert(reading.complete);
    const kept = reading.knowledge.get('p1:0'), classes = kept.ivClasses;
    const user = hit.sets[0][0];
    assert(acceptsEVs(kept, user.evs, user.nature, user.ivs));
    assert(classes?.length && classes.every(n => !kn.ivClasses.includes(n)));
    neutral ??= classes;
    assert.deepEqual(classes, neutral);
  }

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
