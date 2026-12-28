import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const ghost = name => ({ species: 'Shedinja', name, ability: 'Wonder Guard', moves: ['Shadow Ball'] });
  const { observed } = played('gen3customgame', [
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes', 'Explosion'] },
      { species: 'Aerodactyl', ability: 'Rock Head', moves: ['Rock Slide'] }],
    [{ species: 'Abra', ability: 'Synchronize', moves: ['Calm Mind'] }, ghost('One'), ghost('Two')],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['switch 2', 'switch 2'], ['', 'switch 3']], 0);
  const at = observed.indexOf('|-damage|p2a: One|0 fnt|[from] Spikes');
  assert(at > 0 && observed.includes('|faint|p2a: Two'));
  const older = observed.toSpliced(at, 0, '|switch|p1a: Aerodactyl|Aerodactyl, M|100/100');
  assert.deepEqual(inTodaysLines(older), observed);
};
