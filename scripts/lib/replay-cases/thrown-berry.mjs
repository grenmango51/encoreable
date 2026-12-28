import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const { observed } = played('gen9ou', [
    [{ species: 'Politoed', ability: 'Damp', item: 'Aguav Berry', moves: ['Fling'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', item: 'Weakness Policy', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1713200000' : l);
  const at = today.findIndex(l => l.includes('|[from] item: Aguav Berry|[of] p1a: Politoed'));
  assert(at > 0 && today[at + 1].endsWith('|Weakness Policy'), today.slice(-12).join('\n'));
  const old = today.with(at, today[at].split('|[of]')[0]);
  assert.deepEqual(inTodaysLines(old), today);
  assert.deepEqual(inTodaysLines(today), today);

  // The target's own ability can heal it even when the thrown Berry
  // raises a stat. Its heal names the thrower too.
  const second = played('gen9doublesou', [
    [{ species: 'Arboliva', ability: 'Harvest', item: 'Petaya Berry', moves: ['Fling'] },
     { species: 'Greedent', ability: 'Cheek Pouch', moves: ['Swords Dance'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
     { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1', 'move 1, move 1']], 0);
  const boost = second.observed.map(l => l.startsWith('|t:|') ? '|t:|1713200000' : l);
  const heal = boost.findIndex(l => l.endsWith('|[from] ability: Cheek Pouch|[of] p1a: Arboliva'));
  assert(heal > 0 && boost[heal - 1].endsWith('|[from] item: Petaya Berry'), boost.slice(-12).join('\n'));
  assert.deepEqual(inTodaysLines(boost.with(heal, boost[heal].split('|[of]')[0])), boost);
  assert.deepEqual(inTodaysLines(boost), boost);
}
