import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // Some servers named the setter on entry damage and omitted the
  // fainted status. Older versions printed both switches before the hit.
  const play = entrant => played('gen3ou', [
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes', 'Explosion'] },
      { species: 'Aerodactyl', ability: 'Rock Head', moves: ['Rock Slide'] }],
    [{ species: 'Abra', ability: 'Synchronize', moves: ['Calm Mind'] }, entrant],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['switch 2', 'switch 2']], 0).observed;
  const live = play({ species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] });
  const switchIn = live.find(line => line.startsWith('|switch|p1a: Aerodactyl|'));
  const last = play({ species: 'Shedinja', ability: 'Wonder Guard', moves: ['Shadow Ball'] });
  assert(switchIn && !last.includes(switchIn));
  for (const log of [live, last]) {
    const at = log.findIndex(line => line.endsWith('|[from] Spikes'));
    assert(log[at - 1].startsWith('|switch|p2a: '));
    const damage = log[at].replace('|0 fnt|', '|0|') + '|[of] p1: Forretress';
    const old = log.toSpliced(at, log === live ? 2 : 1, switchIn, damage);
    assert.deepEqual(inTodaysLines(old), log);
  }
};
