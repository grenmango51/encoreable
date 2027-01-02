import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, readOff }) => {
  // A later disguise rules out the second evidence pass. The first
  // reader can still link a drain and a fixed hit on the new forme.
  // With just one hit before the switch it needs the entrance bar.
  const play = (hp, one) => played('gen9doublesou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'], evs: { hp: 252, def: 252 } },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] }],
    [{ species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', teraType: 'Water',
      moves: ['Swords Dance', 'Horn Leech'], evs: { hp, def: 1 } },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
  ], ['team 123', 'team 12'], [
    ['move 1 1, move 1', 'move 1 terastallize, move 1'],
    ...one ? [['move 1 2, switch 3', 'move 2 2, move 1']] : [
      ['move 1 1, move 1', 'move 2 2, move 1'],
      ['move 1 1, switch 3', 'move 2 2, move 1'],
    ],
  ], 1);
  for (const one of [true, false]) {
    const game = play(236, one);
    assert(game.observed.some(l => l.startsWith('|replace|')));
    const result = await inferSpreads({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false] });
    assert(result.complete && !result.warnings.length);
    const target = result.pokemon.find(p => p.id === 'p2:0');
    const log = ({ observed }) => battleLines(observed).join('\n');
    let matches = 0, rejected = 0;
    for (let hp = 0; hp <= 252; hp += 4) {
      const other = play(hp, one), [set] = other.sets[1];
      const kept = target.contains(set.evs, set.nature, set.ivs);
      if (log(other) === log(game)) {
        matches++;
        assert(kept, String(hp));
      } else if (!kept) rejected++;
    }
    assert(matches > 1 && rejected > 0);
    if (one) assert.equal(matches + rejected, 64);
  }
};
