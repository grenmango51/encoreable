import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default ({ played }) => {
  const last = formatid => played(formatid, [
    [{ species: 'Charizard', ability: 'Blaze', moves: ['Substitute', 'Growl'], evs: { hp: 12 } },
     { species: 'Blastoise', ability: 'Torrent', moves: ['Tackle'] }],
    [{ species: 'Skarmory', ability: 'Keen Eye', moves: ['Roar', 'Toxic', 'Spikes'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 2'], ['move 1', 'move 3'], ['move 2', 'move 3']], 0)
    .observed.findLast(line => line.startsWith('|-damage|'));
  const line = last('gen3ou@@@hpsharefirstmod');
  assert(line.includes('|15/100 tox'));
  const printed = (hour, id) => last(formatWhenPlayed('gen3ou', [`|t:|${Date.UTC(2025, 5, 26, hour) / 1000}`, line], id));
  assert.equal(printed(10, 'gen3ou-1'), line);
  assert.equal(printed(48, 'gen3ou-1'), line);
  assert.equal(printed(77, 'gen3ou-1'), line);
  assert.equal(printed(94, 'gen3ou-1'), line);
  assert.equal(printed(95, 'gen3ou-1'), last('gen3ou'));
  assert.equal(printed(48, ''), last('gen3ou'));
  assert.equal(printed(10, 'smogtours-gen3ou-1'), last('gen3ou'));
  assert(last('gen3ou').includes('|14/100 tox'));
};
