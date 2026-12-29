import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSets, evSummary } from '../inference/evs.mjs';

export default async ({ played, readOff }) => {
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

  // The same bare immunity can be natural or come from an ability.
  // Both attacks must survive, even when nobody announced Levitate.
  const immune = type => played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power ' + type] }],
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Mean Look'] }],
  ], ['move 1', 'move 1'], [], 2);
  const floating = immune('Ground'), ghost = immune('Fighting');
  assert(floating.observed.includes('|-immune|p2a: Gengar'));
  assert.deepEqual(visible(floating), visible(ghost));
  const resultImmune = await inferSpreads({ ...floating, known: [false, true] });
  assert(resultImmune.complete);
  const immuneKn = resultImmune.knowledge.get('p1:0');
  for (const [type, keep] of [['Ground', true], ['Fighting', true], ['Fire', false]]) {
    const mon = immune(type).sets[0][0];
    assert.equal(acceptsEVs(immuneKn, mon.evs, mon.nature, mon.ivs), keep, type);
  }

  // A natural immunity and a copied one look the same on the hit.
  // Allow the borrowed ability only after it could have been copied.
  for (const [type, foe, copied] of [
    ['Electric', { species: 'Swampert', ability: 'Torrent', moves: ['Curse'] }, false],
    ['Ground', { species: 'Porygon2', ability: 'Trace', moves: ['Recover'] }, true],
  ]) {
    const hit = played('gen3ou', [
      [{ species: 'Gengar', ability: 'Levitate', moves: ['Hidden Power ' + type] }], [foe],
    ], ['move 1', 'move 1'], [], 2);
    assert(hit.observed.includes('|-immune|p2a: ' + foe.species));
    const reading = await inferSpreads({ ...hit, known: [false, true] });
    assert(reading.complete);
    const kept = reading.knowledge.get('p1:0'), user = hit.sets[0][0];
    assert(acceptsEVs(kept, user.evs, user.nature, user.ivs));
    assert.equal(acceptsEVs(kept, user.evs, user.nature, floating.sets[0][0].ivs), copied);
  }

  // Two types give the same effectiveness against the original
  // species. One can connect only after removing its ability.
  for (const [first, type] of [['Calm Mind', 'Psychic'], ['Skill Swap', 'Ground']]) {
    const hit = played('gen3ou', [
      [{ species: 'Alakazam', ability: 'Synchronize', moves: [first, 'Hidden Power ' + type] }],
      [{ species: 'Gengar', ability: 'Levitate', moves: ['Mean Look'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 1']], 2);
    assert(hit.observed.includes('|-supereffective|p2a: Gengar'));
    const reading = await inferSpreads({ ...hit, known: [false, true] });
    assert(reading.complete);
    const kept = reading.knowledge.get('p1:0'), user = hit.sets[0][0];
    assert(acceptsEVs(kept, user.evs, user.nature, user.ivs));
    assert.equal(acceptsEVs(kept, user.evs, user.nature, floating.sets[0][0].ivs), type === 'Ground');
  }

  // The spectator's equipment tracking installs an ability setter.
  // Probing the first immunity must leave the real Levitate for the next.
  const twice = played('gen3ou', [
    [{ species: 'Nidoking', ability: 'Poison Point', moves: ['Hidden Power Fighting', 'Earthquake'] }],
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Mean Look'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  assert.equal(twice.observed.filter(l => l === '|-immune|p2a: Gengar').length, 2);
  const spectator = await inferSpreads({ ...twice, sets: readOff(twice), known: [false, false] });
  assert(spectator.complete);
  assert.deepEqual(spectator.knowledge.get('p1:0').ivClasses, immuneKn.ivClasses);

  // The target can acquire that immunity even when its own
  // species has no such ability.
  const gifted = played('gen3ou', [
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Skill Swap', 'Hidden Power Ground'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 2);
  assert(gifted.observed.includes('|-immune|p2a: Blissey'));
  const traded = await inferSpreads({ ...gifted, known: [false, true] });
  assert(traded.complete);
  const giver = gifted.sets[0][0], taught = traded.knowledge.get('p1:0');
  assert(taught.ivClasses?.length);
  assert(acceptsEVs(taught, giver.evs, giver.nature, giver.ivs));

  // A changed target type can reverse the answer entirely.
  const changed = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility', 'Hidden Power Fire'] }],
    [{ species: 'Porygon2', ability: 'Trace', moves: ['Conversion', 'Ice Beam', 'Recover'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 3']], 2);
  assert(changed.observed.some(l => l.includes('|typechange|')));
  const again = await inferSpreads({ ...changed, known: [false, true] });
  assert(again.complete);
  assert.equal(again.knowledge.get('p1:0').ivClasses, undefined);

  // The same change on the attacker leaves the target's answer intact.
  const convertedUser = played('gen3ou', [
    [{ species: 'Porygon2', ability: 'Trace', moves: ['Conversion', 'Ice Beam', 'Hidden Power Grass'] }],
    [{ species: 'Swampert', ability: 'Torrent', moves: ['Curse'] }],
  ], ['move 1', 'move 1'], [['move 3', 'move 1']], 2);
  assert(convertedUser.observed.includes('|-start|p1a: Porygon2|typechange|Ice'));
  assert(convertedUser.observed.includes('|-supereffective|p2a: Swampert'));
  const after = await inferSpreads({ ...convertedUser, known: [false, true] });
  assert(after.complete);
  assert.deepEqual(after.knowledge.get('p1:0').ivClasses, kn.ivClasses);

  const waived = played('gen3ou', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Foresight', 'Hidden Power Fighting'] }],
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Mean Look'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 2);
  assert(waived.observed.includes('|-resisted|p2a: Gengar'));
  const waivedResult = await inferSpreads({ ...waived, known: [false, true] });
  assert(waivedResult.complete);
  assert.equal(waivedResult.knowledge.get('p1:0').ivClasses, undefined);

  // The earlier neutral hit and the earlier immunity are evidence
  // even when a later hit on the same pair gets another answer.
  const converted = played('gen3ou', changed.sets, ['move 2', 'move 1'], [['move 2', 'move 3']], 2);
  assert(converted.observed.includes('|-supereffective|p2a: Porygon2'));
  const early = await inferSpreads({ ...converted, known: [false, true] });
  assert(early.complete);
  const kept = early.knowledge.get('p1:0'), fire = converted.sets[0][0];
  assert(kept.ivClasses?.length);
  assert(acceptsEVs(kept, fire.evs, fire.nature, fire.ivs));
  assert(!acceptsEVs(kept, fire.evs, fire.nature, ghost.sets[0][0].ivs));

  const marked = played('gen3ou', waived.sets, ['move 2', 'move 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 2);
  assert(marked.observed.includes('|-immune|p2a: Gengar'));
  assert(marked.observed.includes('|-resisted|p2a: Gengar'));
  const first = await inferSpreads({ ...marked, known: [false, true] });
  assert(first.complete);
  assert.deepEqual(first.knowledge.get('p1:0').ivClasses, immuneKn.ivClasses);
};
