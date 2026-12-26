import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { packedSpread } from '../inference/knowledge.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  const mew = { species: 'Mew', ability: 'Synchronize', evs: { hp: 252, spe: 252 } };
  const natdex = (mine, its, turns) => played('gen9nationaldex', [[{ ...mew, ...mine }],
    [{ species: 'Metagross', ability: 'Clear Body', ...its }]], ['team 1', 'team 1'], turns, 1);

  // Natural Gift takes the Berry before it hits, and no line says so. How strong the hit
  // was still goes by which Berry it was: a weak one of a strong Attack or the other way round.
  const gift = (item, atk, nature) => natdex({ moves: ['Soft-Boiled'] },
    { item, nature, evs: { hp: 4, atk }, moves: ['Natural Gift'] }, [['move 1', 'move 1']]);
  const pair = [gift('Roseli Berry', 252, 'Adamant'), gift('Liechi Berry', 72, 'Serious')];
  assert(verifiedReplay(pair[0].observed, pair[1].observed).match);
  const read = await inferSpreads({ ...pair[0], sets: [pair[0].sets[0], readOff(pair[0])[1]], known: [true, false] });
  assert(read.complete && !read.warnings.length);
  for (const { sets: [, [set]] } of pair) {
    assert(read.equipment.get('p2:0').items.includes(set.item), set.item);
    assert(read.pokemon.find(p => p.id === 'p2:0').contains(...packedSpread(set)), `${set.item}: its spread`);
  }

  // So one that has nothing to give for a Trick afterwards had brought something.
  const tricked = natdex({ item: 'Utility Umbrella', moves: ['Trick', 'Soft-Boiled'] },
    { item: 'Roseli Berry', moves: ['Natural Gift', 'Agility'] }, [['move 2', 'move 1'], ['move 1', 'move 2']]);
  assert(tricked.observed.some(l => l.startsWith('|-item|p2a: Metagross|Utility Umbrella')));
  assert.equal(readOff(tricked)[1][0].boxes.item, 'assumed');

  // The Micle Berry that ends here is the one that was thrown at it, not one that it held.
  const thrown = played('gen9ou', [[{ ...mew, item: 'Micle Berry', moves: ['Fling'] }],
    [{ species: 'Iron Moth', ability: 'Quark Drive', item: 'Lagging Tail', moves: ['Heat Wave'] }]],
  ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  assert(thrown.observed.includes('|-enditem|p2a: Iron Moth|Micle Berry'));
  assert.equal(readOff(thrown)[1][0].boxes.item, 'assumed');
};
