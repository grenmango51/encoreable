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
  assert.equal(printed(48, ''), last('gen3ou'));
  assert.equal(printed(10, 'smogtours-gen3ou-1'), last('gen3ou'));
  assert(last('gen3ou').includes('|14/100 tox'));

  // From half HP the same two heals reached 57% then 62%.
  // The simulator now prints the first one as 56%.
  const pair = format => played(format, [
    [{ species: 'Bruxish', ability: 'Strong Jaw', moves: ['Swords Dance'], evs: { hp: 92 } },
     { species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Swords Dance'] }],
    [{ species: 'Maushold', ability: 'Technician', moves: ['Super Fang', 'Protect'] },
     { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 1, move 1', 'move 2, move 1']], 0)
    .observed.filter(l => l.startsWith('|-heal|p1a:'));
  const old = pair('gen9doublesou@@@hpsharefirstmod');
  assert.deepEqual(old.map(l => l.split('|')[3]), ['57/100', '62/100']);
  const at = Date.UTC(2025, 5, 29, 22, 42, 57) / 1000;
  const main = t => pair(formatWhenPlayed('gen9doublesou', ['|t:|' + t, ...old], 'gen9doublesou-1'));
  assert.deepEqual(main(at), old);
  assert.deepEqual(main(at + 1), pair('gen9doublesou'));
};
