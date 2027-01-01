/**
 * npm run champions [-- <catalog records.json>] [--json]
 *
 * Text and protocol coverage, independent of pixel accuracy. Use the same
 * validator pool and optional simulator probes as npm run catalog.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dictionary, formats, interpret } from '../extension/src/champions/model.mjs';
import { templates } from '../extension/src/champions/protocol.mjs';

const file = process.argv.slice(2).find(a => a !== '--json');
const format = formats[0],
  { dex, find } = dictionary(format);
const records = file
  ? JSON.parse(fs.readFileSync(file, 'utf8'))
  : execFileSync(process.execPath, ['scripts/local-catalog.mjs', '--list'], { encoding: 'utf8' })
      .split('\n')
      .filter(s => /^\w+:/.test(s))
      .map(s => ({ key: s.split(/\s/)[0] }));
const types = { move: 'moves', item: 'items', ability: 'abilities', condition: 'conditions', nature: 'natures' };
const rows = [];
for (const record of records) {
  const [kind, id] = record.key.split(':');
  const type = types[kind];
  const name = dex[type].get(id).name || record.name;
  const named = ['move', 'ability', 'item'].includes(kind);
  const fields = [...new Set(templates.filter(t => t.effect === id).map(t => t.field))];
  const signals = [...new Set((record.open?.stats || []).flatMap(s => s.rows.map(r => r.sink)))];
  const reveals = [...new Set((record.closed?.names || []).map(r => r.box))];
  const printed = [
    ...new Set(
      [
        ...(record.open?.stats || []).flatMap(s => s.rows.flatMap(row => [row.at0, row.at32])),
        ...(record.closed?.names || []).map(n => n.line),
      ]
        .filter(l => typeof l === 'string' && l.startsWith('|'))
        .map(l => l.split('|')[1]),
    ),
  ].sort();
  rows.push({
    printed,
    key: record.key,
    name,
    recognized: named ? find(type, name) === name : null,
    fields,
    signals,
    reveals,
    channel: record.open?.outcome,
    silent: Boolean(record.closed?.silence?.length),
  });
}
// Replay the move announcements through the very same parser used by the
// worker. Missing punctuation or a species-like move name must not hide one.
const moves = rows.filter(r => r.key.startsWith('move:'));
const scan = interpret(
  format,
  moves.map(({ name }, i) => ({ time: i * 5, kind: 'message', text: 'The opposing Gengar used ' + name + '!' })),
  'auto',
);
const announcements = new Set(scan.timeline.split('\n').map(line => line.split('|')[3]?.trim()));
for (const r of moves) r.recognized &&= announcements.has(r.name);
const missed = rows.filter(r => r.recognized === false);
if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
else {
  for (const kind of Object.keys(types)) {
    const group = rows.filter(r => r.key.startsWith(kind + ':'));
    const count = f => group.filter(f).length;
    console.log(
      kind,
      group.length,
      '·',
      group.some(r => r.recognized !== null) ? count(r => r.recognized) + ' names read ·' : '',
      count(r => r.fields.length),
      'with dedicated messages',
      ...(file
        ? [
            '·',
            count(r => r.channel === 'CHANNEL'),
            'stat channels ·',
            count(r => r.reveals.length),
            'with closed-sheet reveals ·',
            count(r => r.silent),
            'silent probes',
          ]
        : []),
    );
  }
  if (file) {
    const direct = new Set(['switch', 'move', '-sethp', '-damage', '-heal', ...templates.flatMap(t => t.kinds)]);
    const protocol = [...new Set(rows.flatMap(r => r.printed))].sort();
    console.log('Simulator line types in probes', protocol.join(' '));
    console.log('Types without an observation family', protocol.filter(t => !direct.has(t)).join(' ') || 'none');
  }
  if (file)
    for (const sink of new Set(rows.flatMap(r => r.signals)))
      console.log(sink, rows.filter(r => r.signals.includes(sink)).length);
  console.log(templates.length, 'message patterns. Name checks and simulator probes do not measure video accuracy.');
  for (const r of missed) console.error('Unread', r.key, r.name);
}
if (missed.length) process.exitCode = 1;
