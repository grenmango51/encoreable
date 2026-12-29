import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // The damage fits a modest Attack and the order fits high Speed.
  // Showdown announced Attack as the highest stat, so the two
  // answers must hold together under the same nature and item.
  const play = (nature, evs, item = 'Choice Scarf') => played('gen9doublesou', [
    [{ species: 'Gengar', ability: 'Cursed Body', nature: 'Timid', moves: ['Shadow Ball'], evs: { spa: 252, spe: 252 } },
      { species: 'Pincurchin', ability: 'Electric Surge', moves: ['Protect'] }],
    [{ species: 'Iron Valiant', ability: 'Quark Drive', item, nature, evs, moves: ['Spirit Break'] },
      { species: 'Smeargle', ability: 'Own Tempo', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1']], 1, '1,2,3,1');
  const read = async game => {
    assert(game.observed.some(l => l.endsWith('|quarkdriveatk')));
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, battleDate: '2026-03-01', known: [true, false] }, replay, {
      fielded: [],
      candidatesFor: (s, i, field) => s === 1 && i === 0 && field === 'item'
        ? ['Choice Scarf', 'Assault Vest', '', 'Life Orb', 'Expert Belt'] : [game.sets[s][i][field]],
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const [set] = game.sets[1];
    assert(result.pokemon.find(p => p.id === 'p2:0').contains(set.evs, set.nature, set.ivs || {}));
    return result.equipment.get('p2:0').items;
  };
  assert.deepEqual(await read(play('Careful', { atk: 4, spd: 252, spe: 4 })), ['Choice Scarf']);
  // When the hit fits a stronger attacker, it can also outrun
  // the opponent with an empty slot. Keep both witnesses.
  const evs = { atk: 252, spe: 216 };
  const fast = play('Jolly', evs);
  assert(verifiedReplay(fast.observed, play('Jolly', evs, '').observed).match);
  const items = await read(fast);
  assert(items.includes('') && items.includes('Choice Scarf'));
};
