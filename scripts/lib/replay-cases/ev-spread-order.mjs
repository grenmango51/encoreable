import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { searchReplay } from '../inference/replay-search.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // A fast partner fits the order only with a Scarf on Mew.
  // The spread hit's public percentage requires the Vest.
  const play = (hit, fast) => played('gen9doublesou', [
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Sleep Talk'], evs: { hp: 252, spd: 252 } },
     { species: 'Primarina', ability: 'Torrent', moves: ['Hyper Voice', 'Calm Mind'],
       evs: { spa: 252 }, nature: 'Quiet', ivs: { spe: 0 } }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Swift'], evs: { spd: 252, hp: 252 },
       nature: 'Careful', item: fast ? 'Choice Scarf' : 'Assault Vest' },
     { species: 'Gengar', ability: 'Cursed Body', moves: ['Nasty Plot'],
       ...(fast ? { nature: 'Timid', evs: { spa: 252, spe: 252 } }
               : { nature: 'Quiet', evs: { hp: 252 }, ivs: { spe: 0 } }) }],
  ], ['team 12', 'team 12'], [[hit ? 'move 1, move 1' : 'move 1, move 2', 'move 1, move 1']], 1, '1,2,3,3');
  for (const hit of [false, true]) {
    const game = play(hit, false), other = play(hit, true);
    assert.equal(verifiedReplay(game.observed, other.observed).match, !hit);
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, battleDate: '2026-03-01', known: [true, false] }, replay, {
      fielded: [],
      candidatesFor: (s, i, field) => s === 1 && i === 0 && field === 'item'
        ? ['Assault Vest', 'Choice Scarf'] : [game.sets[s][i][field]],
    });
    assert(result.complete && !result.warnings.length);
    assert.equal(result.equipment.get('p2:0').items.includes('Choice Scarf'), !hit);
    assert(result.equipment.get('p2:0').items.includes('Assault Vest'));
    const fits = (i, set) => result.pokemon.find(p => p.id === 'p2:' + i).contains(set.evs, set.nature, set.ivs || {});
    for (const [i, set] of game.sets[1].entries()) assert(fits(i, set));
    assert.equal(fits(1, other.sets[1][1]), !hit);
  }
};
