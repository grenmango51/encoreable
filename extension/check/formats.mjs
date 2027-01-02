/** Rebuild saved public replays inside the extension. Keep the battle
 * room local, click the client's controls, and check the new branch in Node. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { click, connect, hover, launchChrome, openPlay, sleep, stepOff } from './harness.mjs';
import { clickRecording, recordingsTab } from './entry.mjs';
import { focus, nextButton } from './room.mjs';
import { battleLines } from '../../scripts/lib/protocol.mjs';
import examples from '../../scripts/fixtures/replay-examples.js';
import { checkedTeam } from '../../scripts/lib/replay-teams.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Teams } = require('pokemon-showdown');
require('../../scripts/server/rng-command.js').teachStream(BattleStream);

async function screenshot(page, name) {
  const dir = process.env.ENCOREABLE_UI_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}

// The tooltip's bars run to the most EVs one stat takes, not to 32.
async function checkEVBars(page, id) {
  assert(await hover(page, `#room-${id} [data-tooltip^="activepokemon|0|0"]`));
  const rows = await page.waitFor(`(() => {
    const section = document.querySelector('#tooltipwrapper .sp-panel.sp-ev');
    const rows = [...(section?.querySelectorAll('.sp-row') || [])].map(row => {
      const bar = row.querySelector('.sp-bar').getBoundingClientRect(), fill = row.querySelector('.sp-fill').getBoundingClientRect();
      return { value: row.querySelector('.sp-value').textContent, inside: fill.left >= bar.left - 1 && fill.right <= bar.right + 1 };
    });
    return rows.length === 6 && rows;
  })()`);
  assert(rows.every(row => row.inside && /^\d+(–\d+)?$/.test(row.value)), JSON.stringify(rows));
  assert(rows.some(row => Number(row.value.split('–').at(-1)) > 32), 'EV ranges were cut at the Stat Point limit');
  await screenshot(page, 'gen9ou-tooltip');
  await stepOff(page);
}

// Formats with EVs open the export text, the others Showdown's Teambuilder.
async function editor(page, n) {
  await page.evaluate(`encoreable.editTeams(${n}).catch(err => { window.__editorError = err.message; }); void 0`);
  const text = await page.waitFor(`window.__editorError ? { error: window.__editorError } :
    document.querySelector('.enc-text-dialog')?.open ? { text: true } :
    document.querySelector('.enc-team-dialog')?.open ? { text: false } : null`);
  assert(!text.error, text.error);
  if (text.text) return { text: true, exports: await page.evaluate(`[...document.querySelectorAll('.enc-team-panes textarea')].map(a => a.value)`) };
  const exports = [];
  for (const side of ['p1', 'p2']) {
    assert(await click(page, `.enc-team-dialog [data-id="${side}:0"]`));
    const unknown = await page.evaluate(`document.querySelector('.enc-team-dialog [data-card="${side}:0"] pre')?.textContent || ''`);
    assert.match(unknown, /Unknown/, 'the original evidence keeps unobserved values');
    assert(await click(page, '.enc-team-dialog header [data-action=io]'));
    exports.push(await page.waitFor(`document.querySelector('.enc-io textarea').value`));
    assert(await click(page, '.enc-io [data-action=io]'));
    await page.evaluate(`document.querySelector('.enc-io textarea').value = ''`);
  }
  return { text: false, exports };
}

async function closeEditor(page) {
  const open = '.enc-text-dialog,.enc-team-dialog';
  assert(await click(page, '.enc-text-dialog [data-action=cancel],.enc-team-dialog [data-action=cancel]'));
  await page.waitFor(`!document.querySelector('${open}')`);
}

async function play(page, opened, active) {
  const { n, rooms, turn } = opened;
  const before = await page.evaluate(`encoreable.exportLog(${n})`);
  await page.evaluate(`encoreable.rng(${n}, 'force crit any')`);
  const [id] = rooms;
  await focus(page, id);
  const room = `app.rooms[${JSON.stringify(id)}]`;
  await page.waitFor(`${room}.request?.active?.length === ${active} && ${room}.battle.atQueueEnd`);
  await screenshot(page, before.formatid + '-turn');
  if (before.formatid === 'gen9ou') await checkEVBars(page, id);
  // One room asks each side in turn.
  const asked = new Set();
  for (const end = Date.now() + 60000; Date.now() < end;) {
    const next = await nextButton(page, id);
    if (next.ended || await page.evaluate(`${room}.battle.turn > ${turn}`)) break;
    if (next.busy || next.waiting) { await sleep(250); continue; }
    assert(next.sel && !next.gone, JSON.stringify(next));
    await stepOff(page);
    assert(await click(page, next.sel, next.index));
    asked.add(next.side);
    await sleep(250);
  }
  assert.deepEqual([...asked].sort(), ['p1', 'p2'], 'the native controls did not ask both sides');
  const after = await page.waitFor(`(async () => {
    const log = await encoreable.exportLog(${n});
    const tail = log.inputLog.slice(${before.inputLog.length});
    return ['>p1 ', '>p2 ', '>rng force crit '].every(prefix => tail.some(l => l.startsWith(prefix))) && log;
  })()`);
  const stream = new BattleStream({ keepAlive: true });
  try {
    for (const line of after.inputLog) await stream.write(line);
    for (const side of stream.battle.sides) checkedTeam(stream.battle.format.id, side.team, side.id);
    assert.deepEqual(battleLines(stream.battle.getDebugLog().split('\n')), battleLines(after.log));
  } finally { stream.destroy(); }
}

async function checkPin(page, format) {
  assert(await click(page, '.enc-text-dialog [data-view=pin]'));
  const panel = 'document.querySelector(".enc-pin-panel")';
  assert.equal(await page.evaluate(`${panel}.querySelector('[data-pin-mode]').selectedOptions[0].text`), 'EVs');
  assert.equal(await page.evaluate(`${panel}.querySelectorAll('[data-stat]').length`), 6);
  for (const mode of ['spread', 'set']) {
    await page.evaluate(`(() => {
      const el = ${panel}.querySelector('[data-pin-mode]');
      el.value = '${mode}';
      el.dispatchEvent(new Event('change'));
    })()`);
    assert(await click(page, '.enc-pin-panel [data-pin-run]'));
    const outcome = await page.waitFor(`!${panel}.querySelector('[data-pin-run]').disabled &&
      ${panel}.querySelector('[role=status]').textContent`, 90000);
    assert.match(outcome, /^Replay witness found/);
    assert(await page.evaluate(`${panel}.querySelector('table').textContent.includes('With pin')`));
    if (mode === 'spread') await screenshot(page, format + '-pin');
    assert(await click(page, '.enc-pin-panel [data-pin-clear]'));
  }
}

async function replaceUnseen(page, opened) {
  const before = await page.evaluate(`encoreable.exportLog(${opened.n})`);
  assert(await click(page, '.enc-text-dialog [data-view=sets]'));
  const replacement = 'Kangaskhan @ Leftovers\nAbility: Early Bird\nEVs: 252 HP / 252 Atk / 4 Spe\nAdamant Nature\n- Earthquake';
  const changed = await page.evaluate(`(() => {
    for (const [i, area] of [...document.querySelectorAll('.enc-team-panes textarea')].entries()) {
      const team = area.value.split(/\\n\\s*\\n/);
      const index = team.findIndex(block => block.startsWith('Unseen '));
      if (index < 0) continue;
      team[index] = ${JSON.stringify(replacement)};
      area.value = team.join('\\n\\n');
      return 'p' + (i + 1);
    }
  })()`);
  assert(changed, 'a guessed roster member can be edited');
  assert(await click(page, '.enc-text-dialog [data-action=apply]'));
  const result = await page.waitFor(`document.querySelector('.enc-text-dialog .enc-team-error')?.textContent ||
    (!document.querySelector('.enc-text-dialog') && encoreable.branches().find(b => b.n === ${opened.n}))`);
  assert.equal(result.n, opened.n, JSON.stringify(result));
  const edited = await page.evaluate(`encoreable.exportLog(${result.n})`);
  assert(edited.inputLog.some(line => line.startsWith(`>player ${changed} `) && line.includes('Kangaskhan')));
  assert.deepEqual(battleLines(edited.log), battleLines(before.log));
  await screenshot(page, 'gen3ou-replaced');
}

// Use the throwaway client's own team list. Only the matching format
// should appear, and the empty second pane must still trigger inference.
async function onePlayer(page, id, turn, text) {
  const team = Teams.pack(Teams.import(text));
  await page.evaluate(`window.__priorTeams = Storage.teams;
    Storage.teams = [
      { format: 'gen9ou', team: ${JSON.stringify(team)}, name: 'My OU team' },
      { format: 'gen9doublesou', team: ${JSON.stringify(team)}, name: 'Doubles' },
    ]; void (window.__testImport = encoreable.openReplay(${JSON.stringify(id)}, ${turn}, true))`);
  try {
    await page.waitFor('document.querySelector(".enc-import-dialog")?.open');
    const selected = await page.evaluate(`(() => {
      const select = document.querySelector('.enc-import-dialog select');
      select.selectedIndex = 1;
      select.dispatchEvent(new Event('change'));
      return [...select.options].map(o => o.text);
    })()`);
    assert.deepEqual(selected, ['Paste an export or infer', 'My OU team']);
    await screenshot(page, 'gen9ou-one-player');
    assert(await click(page, '.enc-import-dialog [data-action=import]'));
    const outcome = await page.waitFor(`document.querySelector('.enc-import-dialog .enc-team-error')?.textContent ||
      (!document.querySelector('.enc-import-dialog') && 'done')`, 90000);
    assert.equal(outcome, 'done');
    const opened = await page.evaluate('window.__testImport');
    assert.equal(opened.turn, turn);
    await editor(page, opened.n);
    assert(await click(page, '.enc-text-dialog [data-view=evidence]'));
    const unknown = await page.evaluate(`Array.from(document.querySelectorAll('.enc-team-panes textarea'),
      a => a.value.includes('Unknown Nature'))`);
    assert.deepEqual(unknown, [false, true], 'only the other player has hidden sets');
    await closeEditor(page);

    // Same species, different version of the team. A teambuilder match
    // is only a convenience, and cannot prevent a public reconstruction.
    const wrong = Teams.import(text);
    wrong[0].moves = ['No Such Move'];
    const automatic = await page.evaluate(`(async () => {
      Storage.teams[0].team = ${JSON.stringify(Teams.pack(wrong))};
      const opened = await encoreable.openReplay(${JSON.stringify(id)}, ${turn});
      return { n: opened.n, turn: opened.turn, banner: document.getElementById('encoreable-banner')?.textContent };
    })()`);
    assert.equal(automatic.turn, turn);
    assert.match(automatic.banner, /Inferred both teams after "My OU team"/);
    await editor(page, automatic.n);
    assert(await click(page, '.enc-text-dialog [data-view=evidence]'));
    assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll('.enc-team-panes textarea'),
      a => a.value.includes('Unknown Nature'))`), [true, true]);
    await closeEditor(page);
  } finally { await page.evaluate('Storage.teams = window.__priorTeams; delete window.__priorTeams'); }
}

// The same replay was rebuilt first with both exports, then with just p1.
// Both versions must be independently playable from the recording list.
async function reopenBoth(chrome, page, id, turn) {
  const store = await recordingsTab(chrome);
  const base = `reconstructed-${id}`;
  try {
    await store.waitFor(`document.querySelector('tr[data-id="${base}-2"]') !== null`);
    const partial = await store.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr[data-id^="${base}"]')].find(row =>
        row.querySelector('.tag')?.textContent === 'verified to the start of turn ${turn}');
      if (!row) return null;
      const input = row.querySelector('input[type=number]');
      input.value = '${turn + 1}';
      const past = input.checkValidity();
      input.value = '${turn}';
      return { id: row.dataset.id, past, at: input.checkValidity() };
    })()`);
    assert(partial?.at && !partial.past, 'only a verified turn may be opened from Recordings');
    await screenshot(store, 'gen9ou-recordings');
    for (const [key, hidden] of [[base, []], [base + '-2', ['p2']], [partial.id, []]]) {
      const label = await store.evaluate(`document.querySelector('tr[data-id="${key}"] .teams')?.textContent`);
      assert.match(label, hidden.length ? /’s team inferred$/ : /^Both teams supplied$/);
      const saved = await store.evaluate(`(async () => {
        const row = (await chrome.runtime.sendMessage({ op: 'get', id: '${key}' })).result;
        const again = await chrome.runtime.sendMessage({ op: 'put', name: '${base}', text: row.text });
        return { inferred: JSON.parse(row.text).inference?.inferred || [], again: again.result.id };
      })()`);
      assert.deepEqual(saved, { inferred: hidden, again: key });
      const { tab, got } = await clickRecording(chrome, store, key, turn);
      try {
        assert.equal(got.turn, turn, got.banner);
        assert.equal(got.branch.rooms.length, 1);
      } finally {
        tab.close();
        await fetch(`http://127.0.0.1:${chrome.port}/json/close/${tab.target.id}`);
      }
    }
  } finally {
    store.close();
    await fetch(`http://127.0.0.1:${chrome.port}/json/close/${store.target.id}`);
    await page.send('Page.bringToFront');
  }
}

// The public URL may disappear. Replay its saved response to the real
// extension import code and choose the two concrete sets it just produced.
async function testImport(page, id, log, turn, teams) {
  const format = id.split('-')[0];
  const url = `https://replay.pokemonshowdown.com/${id}.json`;
  await page.send('Fetch.enable', { patterns: [{ urlPattern: url }] });
  page.on('Fetch.requestPaused', req => {
    if (req.request.url !== url) return;
    return page.send('Fetch.fulfillRequest', {
      requestId: req.requestId, responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: 'https://play.pokemonshowdown.com' },
      ],
      body: Buffer.from(JSON.stringify({ id, formatid: format, log,
        players: ['p1', 'p2'].map(side => log.split('\n').find(l => l.startsWith(`|player|${side}|`))?.split('|')[3]),
      })).toString('base64'),
    });
  });
  await page.evaluate(`void (window.__testImport = encoreable.openReplay(${JSON.stringify(id)}, ${turn}, true))`);
  await page.waitFor('document.querySelector(".enc-import-dialog")?.open');
  await page.evaluate(`document.getElementById('enc-import-p1').value = 'No such species'`);
  assert(await click(page, '.enc-import-dialog [data-action=import]'));
  await page.waitFor('document.querySelector(".enc-import-dialog .enc-team-error")');
  assert.equal(await page.evaluate('document.getElementById("enc-import-p1").value'), 'No such species');
  await page.evaluate(`${JSON.stringify(teams)}.forEach((text, i) => {
    const area = document.getElementById("enc-import-p" + (i + 1));
    area.value = text;
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })`);
  await screenshot(page, format + '-import');
  assert(await click(page, '.enc-import-dialog [data-action=import]'));
  const outcome = await page.waitFor(`document.querySelector('.enc-import-dialog .enc-team-error')?.textContent ||
    (!document.querySelector('.enc-import-dialog') && 'done')`, 60000);
  assert.equal(outcome, 'done');
  const second = await page.evaluate('window.__testImport');
  assert.equal(second.turn, turn);
  if (format === 'gen9ou') await onePlayer(page, id, turn, teams[0]);
  // Insert an observation that the simulator cannot print. The original
  // input is unchanged. The extension must save the verified prefix and
  // stop there when asked for the next turn, even with both legal teams.
  if (format === 'gen9ou') {
    log = log.replace(`|turn|${turn}\n`, `|turn|${turn}\n|-message|Unexpected observation\n`);
    await page.evaluate(`void (window.__partial = encoreable.openReplay(${JSON.stringify(id)}, ${turn + 1}, true)
      .then(opened => ({ turn: opened.turn, banner: document.getElementById('encoreable-banner')?.textContent }), err => ({ error: err.message })))`);
    await page.waitFor('document.querySelector(".enc-import-dialog")?.open');
    await page.evaluate(`${JSON.stringify(teams)}.forEach((text, i) => {
      document.getElementById("enc-import-p" + (i + 1)).value = text;
    })`);
    assert(await click(page, '.enc-import-dialog [data-action=import]'));
    await page.waitFor('!document.querySelector(".enc-import-dialog")', 60000);
    const partial = await page.evaluate('window.__partial');
    assert.equal(partial.turn, turn, JSON.stringify(partial));
    assert(partial.banner.includes(`Verified through turn ${turn} of`), partial.banner);
  }
  await page.send('Fetch.disable');
}

export async function run({ root, dist, headful }) {
  const chrome = await launchChrome({ extension: dist, headful });
  try {
    const page = await connect(chrome.port);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    const leaks = [];
    page.on('Network.webSocketFrameSent', p => {
      if (/encoreable\d+-p[12]/.test(p.response.payloadData)) leaks.push(p.response.payloadData);
    });
    await openPlay(page);
    const selected = examples.filter(({ id }) => !process.env.ENCOREABLE_EXAMPLE || id.startsWith(process.env.ENCOREABLE_EXAMPLE));
    assert(selected.length, 'no replay matched ENCOREABLE_EXAMPLE');
    // Exercise full UI, editor, play and import across the four distinct UI families
    // (Champions Teambuilder + NatDex mod, EV singles + bars/pin/reopen, EV doubles, Gen 3),
    // plus Worker-only Z-Move NatDex reconstruction (all 8 formats are already rebuilt in Node by check-formats).
    const UI_FORMATS = new Set(['gen9championsnationaldex', 'gen9ou', 'gen9doublesou', 'gen3ou']);
    const BROWSER_FORMATS = new Set([...UI_FORMATS, 'gen9nationaldex']);
    for (const { id, turn, active } of selected) {
      const fmt = id.split('-')[0];
      if (!process.env.ENCOREABLE_EXAMPLE && !BROWSER_FORMATS.has(fmt)) continue;
      const { log } = JSON.parse(fs.readFileSync(path.join(root, 'recordings/showdown/others-closed', id + '.json')));
      const fullUi = !!process.env.ENCOREABLE_EXAMPLE || UI_FORMATS.has(fmt);
      console.log('  rebuilding ' + id);
      const built = await page.evaluate(`(async () => {
        const result = await encoreable.call('reconstructReplay', {
          source: ${JSON.stringify({ name: id, replay: id, log })}, infer: 'both',
        });
        const r = result.recording;
        if (!result.ok) return { error: result.report };
        if (!${JSON.stringify(fullUi)}) return { count: r.inference.pokemon.length, seconds: result.seconds };
        const opened = await encoreable.openBranch({
          inputLog: r.inputLog.join('\\n'), source: r.reconstructedFrom, turn: ${turn},
          inference: r.inference, teamEvidence: r.teamEvidence, setup: true,
        });
        return { opened, count: r.inference.pokemon.length, seconds: result.seconds };
      })()`);
      assert(!built.error, JSON.stringify(built.error));
      console.log(`  rebuilt in ${built.seconds}s`);
      assert(built.count > 0);
      if (!fullUi) {
        console.log(`  [PASS] ${id} rebuilt in ${built.seconds}s in the extension Worker.`);
        continue;
      }
      assert.equal(built.opened.turn, turn);
      const areas = 'Array.from(document.querySelectorAll(".enc-text-dialog .enc-team-panes textarea"))';
      const { text: asText, exports } = await editor(page, built.opened.n);
      assert(exports.every(t => t && !t.includes('Dynamax Level: 0')), 'internal move marker in the team editor');
      if (asText) {
        assert(await click(page, '.enc-text-dialog [data-view=evidence]'), 'replay evidence tab');
        const evidence = await page.evaluate(`${areas}.map(a => a.readOnly && a.value.includes('Unknown') && a.value.includes(' Nature'))`);
        assert.deepEqual(evidence, [true, true], 'both evidence panes distinguish unobserved values');
      }
      await screenshot(page, id.split('-')[0] + '-evidence');
      if (id.startsWith('gen3ou-')) {
        const text = await page.evaluate(`${areas}[0].value`);
        assert.match(text, /Initial stats narrowed to HP/);
        assert.match(text, /0–255 per stat \(up to 510 total\)/);
        assert.match(text, /0–31 per stat/);
      }
      if (id.startsWith('gen9ou-')) await checkPin(page, 'gen9ou');
      if (id.startsWith('gen3ou-')) await replaceUnseen(page, built.opened);
      else await closeEditor(page);
      await play(page, built.opened, active);
      await testImport(page, id, log, turn, exports);
      if (id.startsWith('gen9ou-')) await reopenBoth(chrome, page, id, turn);
      console.log(`  [PASS] ${id} rebuilt in ${built.seconds}s, the native room at turn ${turn}, RNG and branch replay.`);
    }
    assert.deepEqual(leaks, []);
    page.close();
  } finally { await chrome.close(); }
  return true;
}
