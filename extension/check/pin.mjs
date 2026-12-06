/** A pin in the native client, checked against the simulator's Node result. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { click, connect, declineConsent, launchChrome } from './harness.mjs';
import { inferSpreads } from '../../scripts/lib/inference/infer.mjs';
import {
  STAT_IDS, fullEvs, intersectKnowledge, maskKeys, packKnowledge, unpackKnowledge,
} from '../../scripts/lib/inference/knowledge.mjs';
import { loadSource, maxHpFromLog, setsFromSheet, withLogIdentity } from '../../scripts/lib/replay-source.mjs';

const require = createRequire(import.meta.url);
const { Teams } = require('pokemon-showdown');
const { TEAM_SETS } = require('../../scripts/fixtures/teams.js');

export async function run({ root, dist, headful, screenshotDir }) {
  const dir = path.join(root, 'recordings/showdown/full-sheets');
  const name = fs.readdirSync(dir).find(f => /hoaianhgianlan \(1\)\.html$/.test(f));
  const file = path.join(dir, name);
  const { formatid, players: playerNames, lines: observed, sheets } = loadSource(file);
  const exactSides = new Set([...maxHpFromLog(observed).keys()].map(key => key.slice(0, 2)));
  const channel = !exactSides.size ? 0 : exactSides.size === 1 && exactSides.has('p2') ? 2 : 1;
  const supplied = Teams.pack(Teams.import(TEAM_SETS.alt.p1));
  const sets = [Teams.unpack(supplied), withLogIdentity(setsFromSheet(sheets[1]), observed, 'p2', formatid)];
  const real = Teams.import(TEAM_SETS.alt.p2).find(p => p.species.startsWith('Blastoise'));
  const pin = { id: 'p2:0', evs: fullEvs(real.evs) };
  const node = await inferSpreads({ formatid, sets, known: [true, false], playerNames, observed, channel, pin, threads: 1 });
  assert(node.complete, 'Node should find a witness for the real Blastoise');

  const chrome = await launchChrome({ extension: dist, headful });
  try {
    const page = await connect(chrome.port);
    await page.send('Page.enable');
    await page.send('Page.navigate', { url: 'https://play.pokemonshowdown.com/' });
    await page.waitFor('window.app && window.encoreable && app.rooms[""]', 45000);
    await declineConsent(page);
    const capture = async name => {
      if (!screenshotDir) return;
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshotDir, `${name}.png`), Buffer.from(data, 'base64'));
    };
    const browser = await page.evaluate(`encoreable.call('reconstructReplay', ${JSON.stringify({
      source: { name, html: fs.readFileSync(file, 'utf8') },
      teams: [{ packed: supplied }, null], infer: 'p2', threads: 1,
    })})`);
    assert(browser.ok, 'The fixture replay should rebuild');
    const { recording: rec } = browser;
    const observedInference = JSON.stringify(rec.inference);
    const original = new Map(rec.inference.pokemon.map(p => [p.id, p.knowledge]));
    const expected = [...node.knowledge].filter(([id]) => id !== pin.id).map(([id, kn]) => {
      if (original.has(id)) {
        const base = unpackKnowledge(original.get(id));
        intersectKnowledge(kn, maskKeys(base.keys), base.dom, base.ties, base.natures);
      }
      return { id, knowledge: packKnowledge(kn) };
    });
    const ask = pin => page.evaluate(`encoreable.call('conditionReplay', ${observedInference}, ${JSON.stringify(pin)}, { threads: 1 })`);
    const conditional = await ask(pin);
    assert.equal(conditional.status, 'witnessed');
    assert.deepEqual(conditional.pokemon.map(({ id, knowledge }) => ({ id, knowledge })), expected);
    const pelipper = conditional.pokemon.find(p => p.id === 'p2:3').ranges.spe;
    const originalPelipper = rec.inference.pokemon.find(p => p.id === 'p2:3').stats.spe;
    assert(pelipper.max < originalPelipper.max);
    console.log(`  [PASS] ${expected.length} other Pokémon match Node's pinned knowledge; Pelipper Speed ${originalPelipper.min}–${originalPelipper.max} → ${pelipper.min}–${pelipper.max} SP`);
    const contradicted = await ask({ ...pin, evs: { ...pin.evs, hp: 0 } });
    assert.equal(contradicted.status, 'contradicted');
    assert(!contradicted.pokemon);
    console.log('  [PASS] an excluded spread returns a contradiction without ranges');

    await page.evaluate(`encoreable.openBranch(${JSON.stringify({
      inputLog: rec.inputLog.join('\n'), turn: 3, source: 'Game 2 · cundangcap vs Hoaianhgianlan',
      inference: rec.inference, teamEvidence: rec.teamEvidence, setup: true,
    })})`);
    await click(page, '.enc-team-dialog [data-view=pin]');
    const board = 'document.querySelector(".enc-pin-panel table")';
    const before = await page.evaluate(`${board}.innerText`);
    assert(before.includes('Unconditioned') && !before.includes('With pin'));
    await capture('before-pin');
    await page.evaluate(`(async () => {
      const pin = ${JSON.stringify(pin)};
      const panel = document.querySelector('.enc-pin-panel');
      const picker = panel.querySelector('[data-pin-pokemon]');
      picker.value = pin.id;
      picker.dispatchEvent(new Event('change'));
      for (const [stat, value] of Object.entries(pin.evs)) {
        const select = panel.querySelector('[data-stat=' + stat + ']');
        if (select.value === String(value)) continue;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        while (panel.querySelector('fieldset').disabled) await new Promise(resolve => setTimeout(resolve, 20));
      }
    })()`);
    const selectorValues = await page.evaluate(`[...document.querySelectorAll('.enc-pin-stats select')].map(el => Number(el.value))`);
    assert.deepEqual(selectorValues, STAT_IDS.map(stat => pin.evs[stat]));
    await click(page, '[data-pin-run]');
    const after = await page.waitFor(`${board}.innerText.includes('With pin') && ${board}.innerText`, 150000);
    assert(after.includes('Unconditioned') && after.includes(`${pelipper.min}–${pelipper.max} Spe`));
    await capture('with-pin');
    await click(page, '[data-pin-clear]');
    assert.equal(await page.evaluate(`${board}.innerText`), before);
    await capture('after-clearing-pin');
    console.log('  [PASS] the native client shows both answers, then restores the original ranges on clear');

    const fullSet = await page.evaluate(`(() => {
      const mode = document.querySelector('[data-pin-mode]');
      mode.value = 'set';
      mode.dispatchEvent(new Event('change'));
      return document.querySelector('.enc-pin-panel textarea').value;
    })()`);
    const whole = await ask({ id: pin.id, text: fullSet });
    assert.deepEqual(whole, conditional);
    console.log('  [PASS] pinning the full published set reproduces the same conditional ranges');
    page.close();
  } finally {
    await chrome.close();
  }
  return true;
}
