import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9ou@@@+pokemon:baxcalibur', [
    [{ species: 'Baxcalibur', ability: 'Thermal Exchange', moves: ['Glaive Rush'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['U-turn'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const dated = ['|t:|' + Date.parse('2023-01-09') / 1000, ...observed];
  const old = dated.filter(line => !line.startsWith('|-singlemove|'));
  assert.equal(old.length + 1, dated.length);
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(old), dated);
};
