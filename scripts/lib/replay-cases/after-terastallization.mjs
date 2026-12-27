import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  for (const channel of [0, 1, 2]) {
    const game = played('gen9ou', [
      [{ species: 'Oricorio', ability: 'Dancer', moves: ['Air Slash'], item: 'Mirror Herb', evs: { spe: 252 }, nature: 'Timid' }],
      [{ species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', moves: ['Ivy Cudgel'], teraType: 'Water', nature: 'Brave' }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1 terastallize']], channel);
    const now = game.observed, at = now.indexOf('|-enditem|p1a: Oricorio|Mirror Herb');
    assert(at > 0 && now[at + 2].startsWith('|move|') && now[at + 3].startsWith('|-'));
    const old = now.map(line => line.startsWith('|t:|') ? '|t:|1746683306' : line);
    const next = old.findIndex((line, i) => i > at + 2 && line.startsWith('|move|'));
    assert(next > at + 3);
    old.splice(next - 2, 0, ...old.splice(at, 2));
    assert(!verifiedReplay(old.map(line => line.startsWith('|t:|') ? '|t:|1756683306' : line), now).match);
    assert(!verifiedReplay(old.with(next - 1, old[next - 1].replace('spd', 'spe')), now).match);
    assert(verifiedReplay(old, now).match);
    const options = { ...game, observed: old, battleDate: '2025-05-08' };
    const playback = await searchReplay({ ...options, known: [true, true], maxTrials: 1 });
    assert(playback.built.report.complete);
    assert.equal(playback.built.report.reorderedSlots, 1);
    if (channel === 1) {
      const reading = await inferEVs({ ...options, known: [true, false] }, playback, {
        fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
      });
      assert(reading.checks.some(c => c.what === 'Stat evidence' && c.turn === 1));
      assert(reading.pokemon.find(p => p.id === 'p2:0').contains({ hp: 252 }, 'Brave'));
    }
  }
};
