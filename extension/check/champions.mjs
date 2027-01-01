import { battleLines } from '../../scripts/lib/protocol.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cardsToTeam, interpret, formats } from '../src/champions/model.mjs';
import { protocolMoves, simulate } from '../src/champions/simulation.mjs';
import { scanner } from '../src/champions/scan.mjs';
import { raster } from '../src/champions/ocr.mjs';
import { connect, launchChrome } from './harness.mjs';

const { Teams, BattleStream } = createRequire(import.meta.url)('pokemon-showdown');
const message = (time, text) => ({ kind: 'message', time, text });
const hud = (time, side, slot, owner, text) => ({ kind: 'hp', time, side, slot, owner, text });
const field = text => ({ text, confidence: 90 });
const card = name => ({
  species: field(name),
  moves: ['Iron Defense', 'Body Press', 'Pratect', 'Amnesia'].map(field),
  item: field('Leftovers'),
  ability: field('Clear Body'),
});
const stats = name => ({
  species: field(name),
  points: [32, 0, 10, 0, 24, 0].map((n, i) => ({
    text: String(n),
    gauge: n,
    sign: i === 2 ? 1 : i === 3 ? -1 : 0,
  })),
});

export async function run({ dist, headful }) {
  const format = formats[0],
    teams = ['', ''];
  const cards = [
    { stats: true, slots: [stats('Registeel')] },
    { stats: false, slots: [card('Registeel')] },
  ];
  const set = Teams.import(cardsToTeam(format, cards).text)[0];
  assert.equal(set.nature, 'Impish');
  assert.equal(set.evs.spd, 24);
  assert.equal(set.moves[2], 'Protect');
  const mismatch = cardsToTeam(format, [{ stats: true, slots: [stats('Dragonite')] }, cards[1]]);
  assert.ok(mismatch.warnings.some(w => w.includes('match stats')));
  const events = [
    message(1, 'Opponent sent out Incineroar and Espathra!'),
    message(4, 'Go! Registeel and Kangaskhan!'),
    { kind: 'decision', time: 8 },
    hud(8, 0, 0, 'Registeel', '187/187'),
    hud(8, 1, 1, 'Espathra', '100'),
    message(11, 'Kangaskhan used Fake Out!'),
    message(11.5, 'Kangaskhan used Fake Out!'),
    hud(12, 1, 1, 'Espathra', '80%'),
    message(14, 'The opposing Incineroar used Fake Out!'),
    hud(15, 0, 1, 'Kangaskhan', '193/212'),
    message(18, 'Registeel used Iron Defense!'),
  ];
  const v = interpret(format, events, 'auto', teams);
  assert.equal(v.timeline.split('\n').length, 3);
  assert.match(v.timeline, /Fake Out \| Espathra/);
  assert.equal(v.hp[0].value, '187/187');
  assert.equal(v.hp[1].value, '100%');
  const conflict = interpret(
    format,
    [
      { kind: 'decision', time: 1 },
      hud(1, 1, 1, 'Dragonite', '100'),
      hud(1.5, 1, 1, 'Dragonite', '100'),
      hud(2, 1, 1, 'Dragonite', '10'),
    ],
    'auto',
    teams,
  );
  assert.deepEqual(
    conflict.hp.map(h => h.opening),
    [true, true, false],
  );
  assert.ok(Object.values(conflict.hpWarnings).some(w => w.includes('conflicting HP')));
  const broadcast = interpret(
    format,
    [hud(0, 0, 0, 'Registeel', '59%'), hud(0, 1, 1, 'Espathra', '100%')],
    'broadcast',
    teams,
  );
  assert.equal(broadcast.hp[0].value, '59%');
  const publicOpening = interpret(
    format,
    [
      message(0, 'Opponent sent out Dragonite and Kingambit!'),
      message(2, 'Go! Charizard and Garchomp!'),
      hud(6, 0, 0, 'Charizard', '100%'),
      hud(6, 1, 1, 'Kingambit', '100%'),
      hud(6.7, 1, 0, 'Dragonite', '90%'),
      hud(8, 1, 0, 'Dragonite', '90%'),
      message(15, 'Charizard used Heat Wave!'),
    ],
    'broadcast',
    teams,
  );
  assert.deepEqual(publicOpening.order, ['Charizard, Garchomp', 'Dragonite, Kingambit']);
  assert.ok(publicOpening.hp.every(h => h.opening));
  assert.deepEqual(publicOpening.times, [15]);
  assert.ok(conflict.hp.at(-1).alternative);
  const hits = protocolMoves(
    [
      '|switch|p2a: Gliscor|Gliscor, L50|100/100',
      '|switch|p2b: Archaludon|Archaludon, L50|100/100',
      '|move|p1a: Garchomp|Rock Slide|p2b: Archaludon|[spread] p2a',
      '|switch|p2a: Baxcalibur|Baxcalibur, L50|100/100',
      '|move|p1a: Garchomp|Rock Slide|p2b: Archaludon|[spread] p2a,p2b',
    ],
    new Map(),
  );
  assert.ok(hits[0].targets.has('gliscor'));
  assert.ok(!hits[1].targets.has('gliscor') && hits[1].targets.has('baxcalibur'));
  const cues = interpret(
    format,
    [
      ...events,
      message(19, 'A critical hit on the opposing Espathra!'),
      { kind: 'decision', time: 22 },
      message(24, 'Registeel, came back!'),
      message(26, 'Go! Dragonite!'),
      message(27, 'The battle has ended due to a forfeit.'),
      message(29, 'You defeated Pat!'),
    ],
    'phone',
    teams,
  );
  assert.equal(cues.winner, 0);
  assert.equal(cues.forfeit, true);
  assert.equal(cues.critical[0].species, 'Espathra');
  assert.match(cues.timeline, /2 \| P1 \| Registeel \| switch \| Dragonite/);
  const switched = interpret(
    format,
    [
      ...events,
      { kind: 'decision', time: 23 },
      message(29, 'Opponent withdrew Incineroar!'),
      message(31, 'Opponent sent out Rillaboom!'),
    ],
    'switch',
    teams,
  );
  assert.match(switched.timeline, /2 \| P2 \| Incineroar \| switch \| Rillaboom/);
  const options = { ...v, format, teams, date: '2026-12-11', attempts: 2 };
  const { recording } = simulate(options);
  assert.ok(!recording.inputLog.some(line => line.startsWith('>force')));
  const concession = simulate({ ...options, forfeit: cues.forfeit, winner: cues.winner }).recording;
  assert.equal(concession.inputLog.at(-1), '>forcewin p1');
  assert.equal(concession.champions.simulatedWinner, 0);
  assert.ok(!simulate({ ...options, winner: 0 }).recording.inputLog.some(line => line.startsWith('>force')));
  assert.equal(recording.champions.completed, 1);
  assert.equal(recording.champions.count, 3);
  assert.ok(Number.isInteger(recording.champions.matchedHP));
  assert.ok(recording.champions.matchedHP <= recording.champions.checkedHP);
  assert.ok(!recording.inference && !recording.reconstructed);
  const stream = new BattleStream({ keepAlive: true });
  for (const line of recording.inputLog) await stream.write(line);
  assert.equal(stream.battle.turn, recording.turns);
  assert.deepEqual(battleLines(stream.battle.getDebugLog()), battleLines(recording.log));
  stream.destroy();
  assert.throws(() => simulate({ ...options, timeline: '>eval 1' }), /action line/);
  const empty = raster(new Uint8Array(640 * 360 * 4), 640, 360);
  assert.deepEqual(scanner(() => assert.fail('blank frame'))(empty, 0), []);
  console.log('  [PASS] Team cards, player and public HP, move targets, switches and replayable simulator choices');

  // Load both workers in a real MV3 page. A generated line of plain text
  // exercises WASM, language loading and canvas transfers without game art.
  const chrome = await launchChrome({ headful, extension: dist });
  try {
    const target = await (
      await fetch(
        'http://127.0.0.1:' + chrome.port + '/json/new?chrome-extension://' + chrome.extensionId + '/champions.html',
        { method: 'PUT' },
      )
    ).json();
    const page = await connect(chrome.port, target);
    await page.send('Runtime.enable');
    await page.waitFor('!!document.querySelector("#team0")', 15000);
    const result = await page.evaluate(`(async()=>{
      const worker=new Worker('ocr-worker.js');
      const c=new OffscreenCanvas(1920,1080),ctx=c.getContext('2d');
      ctx.fillStyle='#111';ctx.fillRect(0,0,1920,1080);
      ctx.fillStyle='#fff';ctx.font='36px sans-serif';ctx.fillText('Registeel used Iron Defense!',308,834);
      ctx.fillStyle='#ffed22';ctx.fillText('A critical hit!',308,886);ctx.fillStyle='#fff';
      ctx.font='italic 31px sans-serif';ctx.fillText('Registeel',47,982);
      ctx.font='bold italic 42px sans-serif';ctx.fillText('41',158,1043);
      ctx.font='italic 22px sans-serif';ctx.fillText('%',226,1043);
      const bitmap=c.transferToImageBitmap();
      const reply=await new Promise((resolve,reject)=>{
        worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));
        worker.postMessage({id:1,bitmap,reset:true,time:1,layout:'broadcast'},[bitmap]);
      });
      worker.terminate();
      return reply;
    })()`);
    assert.ifError(result.error);
    assert.ok(
      result.result.some(r => r.kind === 'message' && /Iron Defense/i.test(r.text)),
      JSON.stringify(result),
    );
    assert.ok(
      result.result.some(r => r.kind === 'message' && /critical hit/i.test(r.text)),
      JSON.stringify(result),
    );
    assert.ok(
      result.result.some(r => r.kind === 'hp' && r.side === 0 && r.text === '41'),
      JSON.stringify(result),
    );
    await page.evaluate(`document.querySelector('#order0').value='Salamence, Tyranitar';
      document.querySelector('#order1').value='Greninja, Archaludon';
      document.querySelector('#timeline').value='1 | P2 | Greninja | Ice Beam | Salamence';
      document.querySelector('#timeline').dispatchEvent(new Event('input'));
      document.querySelector('#build').click()`);
    await page.waitFor('!document.querySelector("#build").disabled', 60000);
    assert.equal(
      await page.evaluate('document.querySelector("#result").hidden'),
      false,
      await page.evaluate('document.querySelector("#status").textContent'),
    );
    page.close();
    console.log('  [PASS] Local English OCR and simulation in the packaged Champions importer');
  } finally {
    await chrome.close();
  }
  return true;
}
