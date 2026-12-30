import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inTodaysLines } from '../older-logs.mjs';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Stealth Rock', 'Pursuit'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Confuse Ray'] },
     { species: 'Gliscor', ability: 'Poison Heal', moves: ['Earthquake'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0, '4,2,3,4');
  const dated = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1785816956' : l);
  const at = dated.indexOf('|-activate|p2a: Gengar|move: Pursuit');
  assert(at >= 0 && dated[at + 2].endsWith('|[from] confusion'));
  const older = dated.toSpliced(at, 1);
  assert.deepEqual(inTodaysLines(older), dated);
  assert.deepEqual(inTodaysLines(dated), dated);
  const later = older.map(l => l.startsWith('|t:|') ? '|t:|1795816956' : l);
  assert.deepEqual(inTodaysLines(later), later);

  const packedTeams = game.sets.map(t => Teams.pack(t));
  const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
