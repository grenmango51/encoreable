/**
 * The recordings page: what the store holds, and the way to open any of it at
 * a turn. Imports keep the file's exact text; exports give it back.
 */

import { replayFormat, replayFormatId } from '../../scripts/lib/formats.mjs';
import * as store from './store.js';

function send(request) {
  if (location.protocol === 'chrome-extension:') return chrome.runtime.sendMessage(request);
  sessionStorage.setItem('encoreable-open', JSON.stringify(request));
  location.assign('/battle.html');
  return {ok:true};
}
const demo = document.querySelector('#demo');
if (demo) demo.onclick = () => send({op:'open', replay:{id:'gen9championsvgc2026regmd-2729029399',resume:true}, turn:1});

const rows = document.getElementById('rows');
const empty = document.getElementById('empty');
const status = document.getElementById('status');

function say(text, kind = '') {
  status.textContent = text;
  status.className = kind;
}

const replay = document.getElementById('replay');
document.getElementById('open-replay').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button');
  if (submit.disabled) return;
  const input = replay.value.trim();
  let id = input;
  if (input.includes('/')) {
    let url;
    try { url = new URL(input); } catch { /* Invalid link. */ }
    if (!url || url.origin !== 'https://replay.pokemonshowdown.com' || url.username || url.password) {
      return say('Use a Showdown replay link.', 'error');
    }
    id = url.pathname.slice(1).replace(/(\.json|\.html|\/)$/, '');
  }
  const format = replayFormatId(id);
  if (!format) return say('Use a Showdown replay link.', 'error');
  if (!replayFormat(format)) return say('Unsupported format.', 'error');
  submit.disabled = true;
  say('');
  try {
    const reply = await send({ op: 'open', replay: { id, resume: true }, turn: 1 });
    if (!reply?.ok) throw new Error(reply?.error || 'Could not open replay.');
    replay.value = '';
  } catch (err) { say(err.message, 'error'); }
  finally { submit.disabled = false; }
});

function cell(content, className = '') {
  const td = document.createElement('td');
  if (className) td.className = className;
  if (content instanceof Node) td.append(content);
  else td.textContent = content;
  return td;
}

function button(label, onClick, className = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (className) b.className = className;
  b.addEventListener('click', onClick);
  return b;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function render() {
  const list = await store.list();
  const turns = new Map([...rows.children].map(row => [row.dataset.id, row.querySelector('input')?.value]));
  rows.replaceChildren();
  empty.hidden = list.length > 0;
  for (const r of list) {
    const tr = document.createElement('tr');
    tr.dataset.id = r.id;
    const reach = r.verifiedOpening ?? (r.complete === false ? r.verifiedThroughTurn : r.turns);
    const kind = document.createElement('span');
    kind.className = 'tag';
    kind.textContent = r.analysis ? 'Analysis' : r.champions ? 'Video simulation' : r.reconstructed
      ? (r.complete ? 'rebuilt from a replay' : reach ? `verified to the start of turn ${reach}` : 'no verified opening')
      : 'recorded';
    const players = cell(r.players.filter(Boolean).join(' vs. '));
    if (r.reconstructed && r.inferred) {
      const label = document.createElement('span');
      label.className = 'teams';
      const side = r.inferred[0];
      label.textContent = !side ? 'Both teams supplied' : r.inferred.length === 2 ? 'Both teams inferred'
        : `${r.players[side === 'p1' ? 0 : 1] || side}’s team inferred`;
      players.append(label);
    }

    const turn = document.createElement('input');
    turn.type = 'number';
    turn.min = '1';
    turn.value = turns.get(r.id) ?? '1';
    if (reach) turn.max = String(reach);
    turn.setAttribute('aria-label', `Turn to open ${r.name} at`);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(
      turn,
      button('Open', async () => {
        try {
          if (!turn.reportValidity()) return;
          const reply = await send({ op: 'open', recordingId: r.id, turn: Number(turn.value) || 1 });
          if (!reply || !reply.ok) throw new Error(reply ? reply.error : 'no answer from the extension');
          say('', 'ok');
        } catch (err) { say(err.message, 'error'); }
      }, 'primary'),
      button('Open analysis', async () => {
        const reply = await send({ op:'open', recordingId:r.id, resume:true });
        if (!reply?.ok) say(reply?.error || 'Could not open analysis', 'error');
      }),
      button('Export', async () => {
        const row = await store.get(r.id);
        download(row.name, row.text);
      }),
      button('Delete', async () => {
        if (!confirm(`Delete ${r.name}? A recording cannot be regenerated - export it first if you want to keep it.`)) return;
        await store.remove(r.id);
        say(`Deleted ${r.name}.`);
        render();
      }, 'danger'),
    );

    if (r.analysis) {
      turn.remove();
      actions.querySelector('.primary').remove();
    }
    if (r.reconstructed && !reach) {
      turn.disabled = true;
      actions.querySelector('.primary').disabled = true;
    }
    tr.append(
      cell(r.analysis ? r.branchName || 'Analysis' : r.name, 'name'),
      players,
      cell(r.turns == null ? '-' : String(r.turns), 'num'),
      cell(kind),
      cell(new Date(r.savedAt).toLocaleString()),
      cell(actions),
    );
    rows.append(tr);
  }
}

document.getElementById('import').addEventListener('change', async (event) => {
  const files = [...event.target.files];
  let done = 0;
  const failed = [];
  for (const file of files) {
    try {
      const text = await file.text();
      const analysis = JSON.parse(text).encoreableAnalysis != null;
      await store.put({ name: analysis ? 'Analysis-' + crypto.randomUUID() : file.name, text, source: 'imported' });
      done++;
    } catch (err) {
      failed.push(`${file.name}: ${err.message}`);
    }
  }
  event.target.value = '';
  say(failed.length ? `Imported ${done}; not imported - ${failed.join('; ')}` : `Imported ${done} recording${done === 1 ? '' : 's'}.`, failed.length ? 'error' : 'ok');
  render();
});

// A replay opened in another tab can add a recording while this page is hidden.
const refresh = () => render().catch(err => say(err.message, 'error'));
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();

// A local, opt-in report. Do not copy names, private links, teams or files.
document.querySelector('#report').onclick = async () => {
  const groups = new Map();
  for (const row of await store.list()) {
    if (!row.reconstructed) continue;
    const format = String(row.format).split('@@@')[0];
    if (!replayFormat(format)) continue;
    const entry = groups.get(format) || {format, complete:0, partial:0};
    entry[row.complete ? 'complete' : 'partial']++;
    groups.set(format,entry);
  }
  if (!groups.size) return say('No rebuilt replays yet.');
  download('encoreable-summary.json', JSON.stringify([...groups.values()], null, 2));
};
