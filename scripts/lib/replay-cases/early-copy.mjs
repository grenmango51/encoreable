import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const [species, ability, stamp] of [
    ['Weavile', 'Pressure', 1740676396],
    ['Zamazenta', 'Dauntless Shield', 1756781439],
    ['Slowking', 'Regenerator', 1760167487],
  ]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Gardevoir', ability: 'Trace', moves: ['Calm Mind'] },
        { species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind'] }],
      [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: ['Stealth Rock', 'Charge'] },
        { species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web'] },
        { species, ability, moves: ['Protect'] }],
    ], ['team 12', 'team 123'], [['switch 2', 'move 2'], ['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'switch 2'],
      ['move 1', 'move 1'], ['move 1', 'switch 3'], ['switch 2', 'move 1']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|' + stamp : l);
    const at = lines.findIndex(l => l.includes('|[from] ability: Trace|'));
    const hazards = lines.slice(at - 3, at);
    assert(hazards[0].endsWith('|move: Sticky Web') && hazards[2].endsWith('|[from] Stealth Rock'));
    // A copy on return could start before either hazard, sometimes
    // announcing the same ability again after the last hazard.
    const effects = lines.slice(at, at + (ability === 'Dauntless Shield' ? 3 : 1));
    const old = ability === 'Pressure' ?
      lines.toSpliced(at - 3, 4, lines[at + 1], lines[at].replace('|Trace|', '|'), ...hazards) :
      lines.toSpliced(at - 3, 3 + effects.length, ...effects, ...hazards);
    assert.deepEqual(inTodaysLines(old), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
