/** A pin in the native client, checked against the simulator's Node result. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { click, connect, declineConsent, launchChrome } from './harness.mjs';
import { certifyRanges, inferSpreads, itemClauseProblems } from '../../scripts/lib/inference/infer.mjs';
import {
  STAT_IDS, containsSpread, fullEvs, intersectKnowledge, maskKeys, packKnowledge, pinKnowledge, unpackKnowledge,
} from '../../scripts/lib/inference/knowledge.mjs';
import { battleLines } from '../../scripts/lib/protocol.mjs';
import { usageSpreads } from '../../scripts/lib/mimic.mjs';
import { loadSource, maxHpFromLog, setsFromLog, setsFromSheet, withLogIdentity } from '../../scripts/lib/replay-source.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Teams, TeamValidator } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const { TEAM_SETS } = require('../../scripts/fixtures/teams.js');
const { pickup } = require('../../scripts/fixtures/item-gains.js');

const playerNamesForCheck = ['Open', 'Hidden'];
const checkMon = (species, ability, item = '') => ({
  species, ability, item, moves: ['Protect'], nature: 'Hardy', evs: fullEvs({}), level: 50,
});
const checkTeams = () => [Teams.import(TEAM_SETS.alt.p1), Teams.import(TEAM_SETS.alt.p2)];

async function previewBattle(formatid, teams, orders) {
  const packed = teams.map(team => {
    assert.equal(TeamValidator.get(formatid).validateTeam(team), null);
    return Teams.pack(team);
  });
  const stream = new BattleStream({ keepAlive: true });
  for (const line of [
    `>start ${JSON.stringify({ formatid, seed: [1, 2, 3, 4] })}`,
    ...packed.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: playerNamesForCheck[i], team })}`),
    ...orders.map((order, i) => `>p${i + 1} team ${order}`),
    '>forcelose p1',
  ]) await stream.write(line);
  assert(stream.battle.ended);
  const views = extractChannelMessages(stream.battle.log.join('\n'), [0, 1]);
  stream.destroy();
  return [battleLines(views[0]), battleLines(views[1])];
}

async function checkLegacyCertification(result, options) {
  assert(result.complete);
  assert(itemClauseProblems(options.formatid, result.sets[1])?.length);
  const certificate = await certifyRanges(result, { ...options, maxProbes: 0 });
  assert(Object.values(certificate).some(stats => Object.values(stats).some(range => range.min || range.max)));
}

async function checkIllusion() {
  const formatid = 'gen9championsvgc2026regmd';
  const teams = checkTeams();
  teams[1].splice(0, 3,
    checkMon('Zoroark', 'Illusion'), checkMon('Scizor', 'Technician'), checkMon('Persian-Alola', 'Technician', 'Air Balloon'));
  const [observed, playerLog] = await previewBattle(formatid, teams, ['1342', '3241']);

  const read = setsFromLog(observed, 'p2', formatid, { standIn: true }).sets;
  for (const i of [0, 2]) {
    assert.equal(read[i].boxes.item, 'assumed');
    assert.equal(read[i].item, 'Air Balloon');
  }
  const pinned = { ...teams[1][2], name: read[2].name };
  read[2] = pinned;
  const options = {
    formatid, playerNames: playerNamesForCheck, sets: [teams[0], read], known: [true, false], observed, channel: 0,
    pin: { id: 'p2:2', evs: pinned.evs }, threads: 1,
  };
  const witness = await inferSpreads(options);
  assert(witness.complete, 'The pinned Persian can be the only Air Balloon holder');
  assert.equal(witness.sets[1][2].item, pinned.item);
  assert(!itemClauseProblems(formatid, witness.sets[1])?.length);
  assert.equal(read[0].item, 'Air Balloon', 'The original assumption is preserved');

  // A settled item must survive hypothesis preparation, but it cannot certify an illegal team.
  const conflicting = read.map((set, i) => i === 0 ? { ...set, boxes: { ...set.boxes, item: 'read' } } : set);
  for (const view of [{}, { channel: 1, observed: playerLog, pin: null }]) {
    const illegal = { ...options, ...view, sets: [teams[0], conflicting], readings: false };
    const invalid = await inferSpreads(illegal);
    assert(invalid.built.report.complete, 'The simulator alone can replay the illegal team');
    assert.equal(invalid.complete, false);
    assert.equal(invalid.stop, 'item-clause');
    if (illegal.channel === 1) assert.deepEqual(await certifyRanges(invalid, { ...illegal, outside: true }), {});
  }
  console.log('  [PASS] the closed-sheet Illusion pin drops the conflicting guess and refuses an Item Clause violation');

  assert(!observed.some(line => line.startsWith('|showteam|')));
  const sets = [1, 2].map(n => setsFromLog(observed, `p${n}`, formatid, { standIn: true }).sets);
  const spectatorOptions = {
    formatid, playerNames: playerNamesForCheck, sets, known: [false, false], observed,
    channel: 0, battleDate: '2026-12-07', threads: 1,
  };
  const spectator = await inferSpreads(spectatorOptions);
  // The result at 229ca81. The duplicate assumption comes from the unsettled Illusion.
  assert.equal(spectator.complete, true);
  assert.equal(spectator.stop, 'complete');
  assert.deepEqual(spectator.sets[1].map(set => set.item), ['Air Balloon', '', 'Air Balloon', '', '', '']);
  assert.deepEqual(spectator.pokemon.map(p => p.spreads), Array(12).fill(2869926885));
  assert.equal(spectator.work.events, 10457);
  await checkLegacyCertification(spectator, spectatorOptions);
  console.log('  [PASS] a no-sheet spectator replay preserves the base equipment, spread counts, work and certification');
}

async function checkOtherFormat() {
  const formatid = 'gen9vgc2025regi';
  const teams = structuredClone(pickup.teams);
  teams[1].splice(0, 3,
    checkMon('Zoroark', 'Illusion'), checkMon('Scizor', 'Technician'), checkMon('Persian-Alola', 'Technician', 'Air Balloon'));
  for (const set of teams[1].slice(0, 3)) set.evs.hp = 1;
  const [, observed] = await previewBattle(formatid, teams, ['1342', '3241']);
  const read = setsFromLog(observed, 'p2', formatid, { standIn: true, channel: 1 }).sets;
  const options = {
    formatid, playerNames: playerNamesForCheck, sets: [teams[0], read], known: [true, false],
    observed, channel: 1, battleDate: '2026-12-07', threads: 1,
  };
  const result = await inferSpreads(options);
  assert.deepEqual(result.sets[1].map(set => set.item), ['Air Balloon', '', 'Air Balloon', '', '', '']);
  await checkLegacyCertification(result, options);
  console.log('  [PASS] a dated non-Champions player view preserves the no-sheet Illusion scaffold and certification');
}

async function checkEquipmentCut() {
  const formatid = 'gen9championsvgc2026regmc';
  const teams = checkTeams();
  teams[0][1].ability = 'Frisk';
  teams[1][1].item = 'Banettite';
  teams[1][5] = checkMon('Banette', 'Frisk');
  const [, observed] = await previewBattle(formatid, teams, ['2134', '2134']);
  const read = setsFromLog(observed, 'p2', formatid, { standIn: true, channel: 1 }).sets;
  assert.equal(read[1].item, 'Banettite');
  assert.equal(read[1].boxes.item, 'read');
  assert.equal(read[5].boxes.item, 'assumed');
  const options = {
    formatid, playerNames: playerNamesForCheck, sets: [teams[0], read], known: [true, false],
    observed, channel: 1, battleDate: '2026-12-07', threads: 1,
  };
  const result = await inferSpreads(options);
  assert(result.built.report.complete, 'The itemless benched Banette stand-in can replay the log');
  assert.equal(result.complete, false);
  assert.equal(result.stop, 'equipment-cut');
  // An unsuccessful first search can stop at an earlier limit, before it
  // reaches the completion check. It uses the same excluded equipment.
  const stopped = { ...result, stop: 'probes' };
  assert.deepEqual(await certifyRanges(stopped, {
    ...options, outside: true, onProgress: () => assert.fail('an excluded assignment reached a range probe'),
  }), {});
  console.log('  [PASS] matching the log with a benched stand-in outside the equipment cut is partial');
}

export async function run({ root, dist, headful, screenshotDir }) {
  await checkIllusion();
  await checkOtherFormat();
  await checkEquipmentCut();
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
  const node = await inferSpreads({
    formatid, sets, known: [true, false], playerNames, observed, channel, pin, threads: 1, usage: usageSpreads().spreads,
  });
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
    const roomOnly = [
      '|c:|123|+Spectator|room chat',
      '|uhtml|next-game|<a href="/battle-fixture-privatepw">Join room</a>',
      '|b|battle-fixture-privatepw|Player 1|Player 2',
      '|tempnotify|next-game|Battle ready|Join room',
      '|sentchoice|move 1 1',
    ];
    const noisy = [...observed, ...roomOnly];
    const browser = await page.evaluate(`encoreable.call('reconstructReplay', ${JSON.stringify({
      source: { name, log: noisy.join('\n') },
      teams: [{ packed: supplied }, null], infer: 'p2', threads: 1,
    })})`);
    assert(browser.ok, 'The fixture replay should rebuild');
    const { recording: rec } = browser;
    assert.deepEqual(rec.inference.source.observed, battleLines(observed));
    console.log('  [PASS] the saved inference input omits chat, room links, notifications, and pending choices');
    // Equal stat constraints can share a projection, but the second
    // nature must still be found when checking the actual team.
    const duplicate = await page.evaluate(`(async () => {
      const b = await encoreable.call('branch', ${JSON.stringify(rec.inputLog)}, 3);
      const inf = ${JSON.stringify(rec.inference)};
      const sample = async () => {
        const panel = await encoreable.call('spreadPanel', b.key, inf);
        const mon = panel.pokemon.find(p => p.id === inf.pokemon[0].id);
        await encoreable.call('spreadPanelClose', panel.handle);
        return { nature: mon.nature, usedFits: mon.usedFits, typical: mon.typical, reach: mon.reach };
      };
      const first = await sample();
      const other = first.nature === 'Bold' ? 'Calm' : 'Bold';
      const k = inf.pokemon[0].knowledge;
      inf.pokemon[0].knowledge = { ...k, natures: { [other]: k, [first.nature]: k } };
      const both = await sample();
      delete inf.pokemon[0].knowledge.natures[first.nature];
      const single = await sample();
      await encoreable.call('close', b.key);
      return { first, both, single };
    })()`);
    assert(duplicate.first.usedFits);
    assert.deepEqual(duplicate.both, duplicate.first);
    assert.deepEqual(duplicate.single, { ...duplicate.first, usedFits: false });
    console.log('  [PASS] identical nature projections keep their names for checking the played set');
    const original = new Map(rec.inference.pokemon.map(p => [p.id, p.knowledge]));
    const expected = [...node.knowledge].filter(([id]) => id !== pin.id).map(([id, kn]) => {
      if (original.has(id)) {
        const base = unpackKnowledge(original.get(id));
        intersectKnowledge(kn, maskKeys(base.keys), base.dom, base.ties, base.natures);
      }
      return { id, knowledge: packKnowledge(kn) };
    });
    const ask = (pin, inference = rec.inference, options = {}) => page.evaluate(
      `encoreable.call('conditionReplay', ${JSON.stringify(inference)}, ${JSON.stringify(pin)}, ${JSON.stringify({ threads: 1, ...options })})`,
    );
    // Queue the pin first. A blocked battle worker would finish that
    // search before servicing even a read of its RNG controls.
    const { conditional, order } = await page.evaluate(`(async () => {
      const b = await encoreable.call('branch', ${JSON.stringify(rec.inputLog)}, 3);
      const order = [];
      const pending = encoreable.call('conditionReplay', ${JSON.stringify(rec.inference)}, ${JSON.stringify(pin)}, { threads: 1 })
        .then(result => { order.push('pin'); return result; });
      const state = await encoreable.call('rngCommand', b.key, 'state', ['p1', 'p2']);
      if (state.turn === 3) order.push('rng');
      await encoreable.call('close', b.key);
      return { conditional: await pending, order };
    })()`);
    assert.deepEqual(order, ['rng', 'pin']);
    console.log('  [PASS] the active battle services RNG controls while a pin is being checked');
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

    const incomplete = structuredClone(rec.inference);
    incomplete.complete = false;
    const entry = incomplete.pokemon.find(p => p.id === pin.id);
    const partial = unpackKnowledge(entry.knowledge);
    pinKnowledge(partial, { ...pin.evs, hp: 0 });
    assert(!containsSpread(partial, pin.evs));
    entry.knowledge = packKnowledge(partial);
    const retried = await ask(pin, incomplete);
    assert.equal(retried.status, 'witnessed');
    await assert.rejects(ask({ ...pin, evs: { ...pin.evs, hp: 33 } }, incomplete), /Stat Points total/);
    await assert.rejects(ask({ ...pin, evs: fullEvs({ hp: 32, atk: 32, def: 3 }) }, incomplete), /Stat Points total/);
    console.log('  [PASS] incomplete bounds cannot reject a valid pin and illegal points are still rejected');

    const exhausted = await ask(pin, rec.inference, { maxProbes: 0 });
    assert.equal(exhausted.status, 'unverified');
    assert.match(exhausted.message, /search stopped/);
    assert(!exhausted.pokemon);
    console.log('  [PASS] the exhausted search is unverified and returns no ranges');

    const openEditor = inference => page.evaluate(`encoreable.openBranch(${JSON.stringify({
      inputLog: rec.inputLog.join('\n'), turn: 3, source: 'Game 2 · cundangcap vs Hoaianhgianlan',
      inference, teamEvidence: rec.teamEvidence, setup: true,
    })})`);
    await openEditor(rec.inference);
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

    await click(page, '.enc-team-dialog [data-action=cancel]');
    await openEditor(incomplete);
    await click(page, '.enc-team-dialog [data-view=pin]');
    assert((await page.evaluate(`${board}.innerText`)).includes('Original (incomplete)'));
    const hpOptions = await page.evaluate(`(() => {
      const panel = document.querySelector('.enc-pin-panel');
      const picker = panel.querySelector('[data-pin-pokemon]');
      picker.value = ${JSON.stringify(pin.id)};
      picker.dispatchEvent(new Event('change'));
      return [...panel.querySelector('[data-stat=hp]').options].map(option => Number(option.value));
    })()`);
    assert(hpOptions.includes(pin.evs.hp));
    await capture('incomplete-pin');
    console.log('  [PASS] the picker labels the incomplete analysis and offers a value it excluded');
    page.close();
  } finally {
    await chrome.close();
  }
  return true;
}
