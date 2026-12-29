import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default function ({ played }) {
  const format = 'gen9doublesou';
  const play = item => played(format, [
    [{ species: 'Tinkaton', ability: 'Own Tempo', item, moves: ['Protect'] },
      { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] }],
    [{ species: 'Arcanine', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Gyarados', ability: 'Intimidate', moves: ['Dragon Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0).observed;
  const now = play('Clear Amulet'), bare = play('');
  const source = bare.find(l => l.startsWith('|-fail|p1a: Tinkaton|unboost|atk|'));
  const triggers = now.flatMap((l, i) => l.startsWith('|-fail|p1a: Tinkaton|unboost|') ? [i] : []);
  assert(source && triggers.length === 2);
  const old = lines => ['|t:|1720000000', ...lines.filter(l => !l.startsWith('|t:|'))];
  for (const i of triggers) {
    const earlier = old(now.with(i, source.replace('|atk|', '|Attack|')));
    const read = inTodaysLines(earlier);
    assert.deepEqual(battleLines(read), battleLines(now));
    assert.deepEqual(inTodaysLines(read), read);
    const { sets, boxes } = setsFromLog(read, 'p1', format, { standIn: true });
    assert.equal(sets[0].ability, 'Own Tempo');
    assert.equal(sets[0].item, 'Clear Amulet');
    assert.equal(boxes[0].ability, 'read');
    assert.equal(boxes[0].item, 'read');
  }
  assert.deepEqual(inTodaysLines(now), now);
  assert.deepEqual(inTodaysLines(old(bare)), old(bare));
  const split = old(now.with(triggers[0], source).toSpliced(triggers[1], 0, '|-item|p1a: Tinkaton|Clear Amulet'));
  assert.deepEqual(inTodaysLines(split), split);
}
