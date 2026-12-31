import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  for (const channel of [0, 1, 2]) {
    const game = played('gen9doublesou', [
      [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind'] },
       { species: 'Cloyster', ability: 'Skill Link', item: 'White Herb', moves: ['Shell Smash'] }],
      [{ species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] },
       { species: 'Quaquaval', ability: 'Moxie', item: 'Mirror Herb', moves: ['Bulk Up'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], channel);
    const now = game.observed, cure = now.indexOf('|-enditem|p1b: Cloyster|White Herb');
    assert(cure > 0 && now[cure + 2].endsWith('|Mirror Herb'));
    const dated = stamp => now.map(line => line.startsWith('|t:|') ? '|t:|' + stamp : line);
    const old = inTodaysLines(dated(1747332534));
    assert(old[cure].endsWith('|Mirror Herb') && old[cure + 4] === now[cure]);
    assert(!verifiedReplay(old.with(cure + 1, old[cure + 1].replace('|2|', '|1|')), now).match);
    assert(!verifiedReplay(old.map(l => l.startsWith('|t:|') ? '|t:|1756683306' : l), now).match);
    assert(verifiedReplay(old, now).match);
    const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert.equal(built.report.reorderedSlots, 1);
  }
};
