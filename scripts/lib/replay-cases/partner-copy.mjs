import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // Before 0f663cd46 the item copied the boost after the first
  // move, even when the holder's partner Terastallized in between.
  for (const channel of [0, 1, 2]) {
    const game = played('gen9doublesou', [
      [{ species: 'Slowking', ability: 'Own Tempo', moves: ['Amnesia'] },
        { species: 'Ogerpon-Hearthflame', ability: 'Mold Breaker', item: 'Hearthflame Mask',
          moves: ['Ivy Cudgel'], teraType: 'Fire', evs: { spe: 252 } }],
      [{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Calm Mind'], item: 'Mirror Herb' },
        { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'], teraType: 'Water' }],
    ], ['team 12', 'team 12'], [['move 1, move 1 2 terastallize', 'move 1, move 1 terastallize']], channel);
    const now = game.observed, at = now.indexOf('|-enditem|p2a: Gardevoir|Mirror Herb');
    assert(at > 0 && now[at + 2] === '|-terastallize|p2b: Slowbro|Water');
    const old = now.map(line => line.startsWith('|t:|') ? '|t:|1747800000' : line);
    const next = old.findIndex((line, i) => i > at + 3 && line.startsWith('|move|'));
    assert(next > at + 4);
    old.splice(next - 2, 0, ...old.splice(at, 2));
    assert(!verifiedReplay(old.with(next - 1, old[next - 1].replace('atk', 'spe')), now).match);
    assert(!verifiedReplay(old.map(line => line.startsWith('|t:|') ? '|t:|1748203078' : line), now).match);
    assert(verifiedReplay(old, now).match);
    const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
    assert(built.report.complete);
    assert.equal(built.report.reorderedSlots, 1);
  }
};
