import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Banette', ability: 'Insomnia', moves: ['Skill Swap', 'Calm Mind'] },
      { species: 'Pinsir', ability: 'Hyper Cutter', moves: ['Protect'] }],
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Spikes', 'Spore', 'Splash'], evs: { hp: 4 }, ivs: { spe: 0 }, nature: 'Brave' }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['switch 2', 'move 3'], ['switch 2', 'move 3']], 0);
  const at = observed.indexOf('|-damage|p1a: Banette|88/100 slp|[from] Spikes');
  assert(at > 0);
  const old = observed.slice();
  old.splice(at, 3, observed[at + 1], observed[at + 2], observed[at].replace(' slp', ''));
  assert.deepEqual(inTodaysLines(old), observed);
};
