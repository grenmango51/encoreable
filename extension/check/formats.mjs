/** Rebuild saved public replays inside the extension. Keep the two rooms
 * local, click the client's controls, and check the new branch in Node. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { click, connect, declineConsent, launchChrome, sleep, stepOff } from './harness.mjs';
import { focus, nextButton } from './room.mjs';
import { battleLines } from '../../scripts/lib/protocol.mjs';
import { checkedTeam } from '../../scripts/lib/replay-teams.mjs';

const require = createRequire(import.meta.url);
const { BattleStream } = require('pokemon-showdown');
require('../../scripts/server/rng-command.js').teachStream(BattleStream);

const examples = [
  ['gen9championsbssregmd-2731460388', 2, 1],
];

async function screenshot(page, name) {
  const dir = process.env.ENCOREABLE_UI_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}

async function play(page, opened, active) {
  const { n, rooms, turn } = opened;
  const before = await page.evaluate(`encoreable.exportLog(${n})`);
  await page.evaluate(`encoreable.rng(${n}, 'force crit any')`);
  for (const id of rooms) {
    await focus(page, id);
    const room = `app.rooms[${JSON.stringify(id)}]`;
    await page.waitFor(`${room}.request?.active?.length === ${active} && ${room}.battle.atQueueEnd`);
    if (id === rooms[0]) await screenshot(page, before.formatid + '-turn');
    let actions = 0;
    for (let count = 0; count < 10; count++) {
      const next = await nextButton(page, id);
      if (next.busy || next.ended || next.waiting) break;
      assert(next.sel && !next.gone, JSON.stringify(next));
      await stepOff(page);
      assert(await click(page, next.sel, next.index));
      actions++;
      await sleep(250);
      if (await page.evaluate(`${room}.battle.turn > ${turn} || ${room}.choice?.waiting`)) break;
    }
    assert(actions > 0, 'no native choice on ' + id);
  }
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
    await page.send('Page.navigate', { url: 'https://play.pokemonshowdown.com/' });
    await page.waitFor('window.app && window.encoreable && app.__encoreableHooked', 45000);
    await declineConsent(page);
    for (const [id, turn, active] of examples) {
      if (process.env.ENCOREABLE_EXAMPLE && !id.startsWith(process.env.ENCOREABLE_EXAMPLE)) continue;
      const { log } = JSON.parse(fs.readFileSync(path.join(root, 'recordings/showdown/others-closed', id + '.json')));
      console.log('  rebuilding ' + id);
      const built = await page.evaluate(`(async () => {
        const result = await encoreable.call('reconstructReplay', {
          source: ${JSON.stringify({ name: id, replay: id, log })}, infer: 'both', threads: 1,
        });
        const r = result.recording;
        if (!result.ok) return { error: result.report };
        const opened = await encoreable.openBranch({
          inputLog: r.inputLog.join('\\n'), source: r.reconstructedFrom, turn: ${turn},
          inference: r.inference, teamEvidence: r.teamEvidence, setup: true,
        });
        return { opened, count: r.inference.pokemon.length, seconds: result.seconds };
      })()`);
      assert(!built.error, JSON.stringify(built.error));
      assert.equal(built.opened.turn, turn);
      assert(built.count > 0);
      assert(await click(page, '.enc-team-dialog [data-view=evidence]'));
      assert(await page.evaluate(`Array.from(document.querySelectorAll('.enc-team-dialog textarea'))
        .every(a => a.readOnly && a.value.includes('Unknown') && a.value.includes(' Nature'))`));
      await screenshot(page, id.split('-')[0] + '-evidence');
      assert(await click(page, '.enc-team-dialog [data-action=cancel]'));
      await play(page, built.opened, active);
      console.log(`  [PASS] ${id} rebuilt in ${built.seconds}s, both native rooms at turn ${turn}, RNG and branch replay.`);
    }
    assert.deepEqual(leaks, []);
    page.close();
  } finally { await chrome.close(); }
  return true;
}
