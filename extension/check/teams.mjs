/** Team edits in the real client, including failure, replay and reload contracts. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { click, connect, declineConsent, launchChrome } from './harness.mjs';
import { battleLines, firstDivergence } from '../../scripts/lib/protocol.mjs';
import { freshKnowledge, packKnowledge } from '../../scripts/lib/inference/knowledge.mjs';

const require = createRequire(import.meta.url);
const { BattleStream } = require('pokemon-showdown');
require('../../scripts/server/rng-command.js').teachStream(BattleStream);

export async function run({ root, dist, headful }) {
  const recording = JSON.parse(fs.readFileSync(path.join(root, 'recordings/local/branched/gen9championsvgc2026regmb-200.log.json')));
  const chrome = await launchChrome({ extension: dist, headful });
  let failures = 0;
  const check = (ok, what) => { console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${what}`); if (!ok) failures++; };
  try {
    const page = await connect(chrome.port);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    const leaks = [];
    page.on('Network.webSocketFrameSent', p => { if (/encoreable\d+-p[12]/.test(p.response.payloadData)) leaks.push(p.response.payloadData); });
    await page.send('Page.navigate', { url: 'https://play.pokemonshowdown.com/' });
    await page.waitFor('window.app && window.encoreable', 45000);
    await declineConsent(page);
    const source = await page.evaluate(`encoreable.openBranch({inputLog:${JSON.stringify(recording.inputLog.join('\n'))}, turn:4, source:'Team editor check', gameId:'reconstructed-check', replay:'check'})`);
    check(await page.evaluate(`!!document.querySelector('[data-op=reload]:not(.enc-outdated)')`), 'the current engine needs no update badge');
    check(await page.evaluate(`!document.querySelector('.enc-team-dialog') && !!document.querySelector('.enc-team-toolbar')`), 'the native battle opens directly with one editor control');
    await page.evaluate(`encoreable.editTeams(${source.n})`);
    const layout = await page.evaluate(`(() => {
      const d=document.querySelector('.enc-team-dialog');
      return d.open && d.querySelectorAll('nav button').length===12 && d.querySelectorAll('input[type=range]').length===6 && !d.querySelector('[data-view]');
    })()`);
    check(layout, 'one workspace exposes all twelve sets and six sliders without setup or mode tabs');
    await page.waitFor(`document.querySelector('.enc-status').dataset.state === 'fit'`, 30000);
    const original = await page.evaluate(`encoreable.exportLog(${source.n})`);
    // A valid knowledge object exercises range formatting without doing inference in a UI check.
    const inferred = { inferred: ['p1'], pokemon: [{ id: 'p1:0', knowledge: packKnowledge(freshKnowledge({}, false)) }] };
    const evidence = await page.evaluate(`encoreable.call('teamEditor',1,${JSON.stringify(inferred)})`);
    check(evidence.evidence[0].includes('0-32 HP') && evidence.evidence[0].includes('@ Unknown') && evidence.evidence[0].includes('Unknown Nature'), 'unknown fields and stat ranges are preserved as uncertainty');
    const guard = await page.evaluate(`(async()=>{
      const m=await encoreable.call('teamEditor',1), results=[];
      for(const [from,to] of [['EVs: 24 HP','EVs: 24-32 HP'],['Modest Nature','Unknown Nature'],['EVs: 24 HP','EVs: 33 HP'],['EVs: 24 HP','IVs: 0 Atk\\nEVs: 24 HP']]) {
        const teams=m.teams.slice(); teams[0]=teams[0].replace(from,to);
        try {await encoreable.call('editTeams',1,teams,m.token,{threads:1,maxProbes:1});results.push(false)}catch(e){results.push(true)}
      }
      const same=await encoreable.call('editTeams',1,m.teams,m.token,{threads:1,maxProbes:1});
      if(same.ok) await encoreable.call('close',same.opened.key);
      const whitespace=[];
      for(const value of ['EVs: 24  HP','EVs:24 HP','EVs:\\t24\\tHP']) {
        const teams=m.teams.slice();teams[0]=teams[0].replace('EVs: 24 HP',value);
        const r=await encoreable.call('editTeams',1,teams,m.token,{threads:1,maxProbes:1});
        whitespace.push(r.ok&&!r.changed);
        if(r.ok) await encoreable.call('close',r.opened.key);
      }
      const ballTeams=m.teams.slice();ballTeams[0]=ballTeams[0].replace('Ability: Blaze','Pokeball: Ultra Ball\\nAbility: Blaze');
      const withBall=await encoreable.call('editTeams',1,ballTeams,m.token,{threads:1,maxProbes:1});
      const ballModel=withBall.ok&&await encoreable.call('teamEditor',withBall.opened.key);
      const ballAgain=ballModel&&await encoreable.call('editTeams',withBall.opened.key,ballModel.teams,ballModel.token,{threads:1,maxProbes:1});
      const ball=ballModel&&ballModel.teams[0].includes('Pokeball: Ultra Ball')&&ballAgain.ok&&!ballAgain.changed;
      if(withBall.ok) await encoreable.call('close',withBall.opened.key);
      if(ballAgain?.ok) await encoreable.call('close',ballAgain.opened.key);
      const bad=m.teams.slice(); bad[0]=bad[0].replace('- Dragon Claw','- Dragon Tail');
      const failed=await encoreable.call('editTeams',1,bad,m.token,{threads:1,maxProbes:1});
      const other=await encoreable.call('open',m.token);
      const pending=encoreable.call('editTeams',other.key,bad,other.inputLog,{threads:1,maxProbes:1})
        .then(()=>false,err=>err.message.includes('battle advanced'));
      await encoreable.call('close',other.key);
      return {stale:await pending,guard:results.every(Boolean),same:same.ok&&!same.changed,whitespace:whitespace.every(Boolean),ball,failed:!failed.ok&&failed.message.includes('does not rule out'),original:(await encoreable.exportLog(${source.n})).inputLog};
    })()`);
    check(guard.guard, 'range syntax, unknown choices, illegal Stat Points and IVs cannot silently enter the simulator');
    check(guard.stale, 'closing the source during a dice search discards its result');
    check(guard.same, 'applying unchanged teams retains their inference');
    check(guard.whitespace, 'extra spaces, tabs and a missing space after the stat colon preserve every value');
    check(guard.ball, 'Poké Ball metadata survives exporting, editing and applying the editor’s own exports');
    check(guard.failed && JSON.stringify(guard.original) === JSON.stringify(original.inputLog), 'an incomplete rebuild leaves the original intact and rules out nothing');

    const set = (selector, value) => page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input',{bubbles:true}));
      return el.value;
    })()`);
    const action = name => click(page, '.enc-team-dialog [data-action=' + name + ']');
    const slider = stat => '.enc-team-dialog [name=evslider-' + stat + ']';
    check(await set(slider('atk'), 10) === '0', 'a full budget refuses increases');
    await set(slider('hp'), 23);
    check(await set(slider('atk'), 10) === '1' && await page.evaluate(`document.querySelector('.totalev').textContent === '0'`), 'reducing first frees only the released points');
    await click(page,'[data-key=all]');
    check(await page.evaluate(`document.querySelectorAll('.enc-locks [aria-pressed=true]').length === 6`),'whole-spread lock includes every stat');
    await action('reset');
    await action('io');
    const text = await page.waitFor(`document.querySelector('.enc-io textarea').value`);
    await set('.enc-io textarea', text.replace('EVs: 24 HP', 'EVs: 24-32 HP'));
    await action('import');
    await page.waitFor(`document.querySelector('.enc-status').dataset.state === 'error'`);
    check(await page.evaluate(`document.querySelector('.enc-io textarea').value.includes('24-32 HP')`), 'invalid imports preserve draft text');
    await action('reset');
    await click(page, '.enc-team-dialog [data-id="p1:1"]');
    await set('[data-field=move0]', 'Play Rough');
    await set(slider('def'), 18);
    await set(slider('atk'), 1);
    check(await page.evaluate(`document.querySelector('[data-action=apply]').disabled`), 'edits immediately invalidate previous verification');
    await page.waitFor(`!document.querySelector('[data-action=apply]').disabled`, 30000);
    await set('[name=stat-atk]', '');
    await set('[name=stat-atk]', '1');
    await page.waitFor(`!document.querySelector('[data-action=apply]').disabled`, 30000);
    check(await page.evaluate(`!document.querySelector('.enc-team-dialog[aria-busy=true]') && !document.querySelector('[data-action=auto]').disabled`),
      'retyping the same stat rechecks the draft and releases Autocomplete');
    check(await page.evaluate(`document.querySelector('.enc-review').textContent.includes('Spirit Break → Play Rough')`), 'the proposed turn and changes can be reviewed');
    await action('apply');
    const edited = await page.waitFor(`(() => {const b=encoreable.branches().find(b=>b.n===${source.n});return !document.querySelector('.enc-team-dialog')&&b})()`, 30000);
    const played = await page.evaluate(`encoreable.exportLog(${edited.n})`);
    // Read what the native room received, rather than assuming a worker session id.
    const request = await page.waitFor(`(() => {const r=app.rooms[${JSON.stringify(edited.rooms[0])}];return r?.request?.active&&r.request})()`, 10000);
    check(played.turn === 4 && request.active.some(slot => slot.moves?.some(m => m.id === 'playrough')),
      'Apply updates the active turn-4 branch whose native move buttons use the edited move');
    check(played.inputLog.some(l => l.includes('32,1,18,,15,')), 'the branch input log contains the edited Stat Points');
    const history = async key => {
      await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',ctrlKey:true,bubbles:true}))`);
    };
    check(edited.lines.length === 1, 'Apply did not clone a branch');
    await history('z');
    await page.waitFor(`encoreable.exportLog(${edited.n}).then(l=>JSON.stringify(l.inputLog)===${JSON.stringify(JSON.stringify(original.inputLog))})`);
    check(JSON.stringify((await page.evaluate(`encoreable.exportLog(${source.n})`)).inputLog) === JSON.stringify(original.inputLog), 'undo restores the exact original');
    await history('y');
    await page.waitFor(`encoreable.exportLog(${edited.n}).then(l=>JSON.stringify(l.inputLog)===${JSON.stringify(JSON.stringify(played.inputLog))})`);
    check(JSON.stringify((await page.evaluate(`encoreable.exportLog(${source.n})`)).inputLog) === JSON.stringify(played.inputLog), 'redo restores the edited battle exactly');
    // A branch must replay from its own input log, with no hidden state patch.
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const chunk of stream) void chunk; })();
    await stream.write(played.inputLog.join('\n'));
    const diff = firstDivergence(battleLines(played.log), battleLines(stream.battle.getDebugLog()));
    await stream.writeEnd(); await drain;
    check(!diff, 'the edited browser battle replays identically in Node');

    // Simulate updating just the extension between visits.
    await page.evaluate(`new Promise((resolve,reject) => {
      window.__beforeTeamReload = true;
      const req = indexedDB.open('encoreable-analysis');
      req.onsuccess = () => {
        const tx = req.result.transaction('games','readwrite');
        const games = tx.objectStore('games');
        const get = games.get('reconstructed-check');
        get.onsuccess = () => {
          const saved = get.result;
          saved.bases[saved.latest].engine = 'previous';
          games.put(saved,saved.id);
        };
        tx.oncomplete = () => { req.result.close(); resolve(true); };
        tx.onabort = () => reject(tx.error);
      };
    })`);
    await page.send('Page.reload');
    await page.waitFor(`!window.__beforeTeamReload && window.encoreable && encoreable.branches().some(b=>b.n===${edited.n}) && app.rooms[${JSON.stringify(edited.rooms[0])}]?.request`, 45000);
    const restored = await page.evaluate(`encoreable.exportLog(${edited.n})`);
    check(await page.evaluate(`!!document.querySelector('[data-op=reload].enc-outdated')`), 'restoring an older analysis marks Reload');
    check(JSON.stringify(restored.inputLog) === JSON.stringify(played.inputLog), 'the edited branch survives a page reload');
    await page.evaluate(`encoreable.editTeams(${edited.n})`);
    await click(page, '.enc-team-dialog [data-id="p1:1"]');
    check(await page.evaluate(`document.querySelector('[data-field=move0]').value === 'Play Rough'`), 'edited move survives reload');
    check(await page.evaluate(`document.querySelector('.enc-team-dialog pre').textContent.includes('Spirit Break')`), 'original evidence survives separately');
    check(await page.evaluate(`document.querySelector('[data-key=atk]').getAttribute('aria-pressed') === 'true' &&
      document.querySelector('[data-key=def]').getAttribute('aria-pressed') === 'true'`), 'manual stat locks survive Apply and page reload');
    await action('cancel');
    const op = key => click(page, '[data-op=' + key + ']');
    const tree = () => page.evaluate('encoreable.branches()[0]');
    await op('tree');
    await page.waitFor('document.querySelector(".enc-tree:not([hidden]) section")');
    check(await page.evaluate(`!document.querySelector('[data-op=copy],[data-op=in],[data-op=out]')`),
      'branching needs no copy or zoom toolbar');
    const hover = async selector => {
      const pos = await page.evaluate(`(() => {
        const el=document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({block:'nearest',inline:'nearest'});
        const r=el.getBoundingClientRect();
        return {x:r.x+r.width/2,y:r.y+r.height/2};
      })()`);
      await page.send('Input.dispatchMouseEvent',{ type:'mouseMoved', ...pos });
    };
    const from = (id,turn) => `[data-line="${id}"] [data-op=fork][data-turn="${turn}"]`;
    await hover(from(1,4));
    check(await page.evaluate(`getComputedStyle(document.querySelector('${from(1,4)} i')).opacity==='1' &&
      [...document.querySelectorAll('[data-op=fork] i')].filter(el=>getComputedStyle(el).opacity==='1').length===1`),
      'hovering between turns reveals only that branch button');
    await click(page,from(1,4));
    await page.waitFor('document.querySelector(".enc-tree:not([hidden]) section:nth-child(2)")');
    check(await page.evaluate(`(() => {
      const source = document.querySelector('[data-line="1"]'), child = document.querySelector('[data-line="2"]');
      const box = (row,t) => row.querySelector('[title="Turn '+t+'"]').getBoundingClientRect();
      return child.querySelectorAll('[data-op=turn]').length === 1 && child.querySelector('.enc-join') &&
        box(source,1).top < box(source,2).top && box(source,4).top === box(child,4).top &&
        box(source,4).right < box(child,4).left && child.querySelector('[data-op=rename]').checkVisibility({checkOpacity:true});
    })()`), 'a named fork starts beside its decision, with one vertical shared history and a visible pencil');
    const jump = async (id,turn) => {
      await click(page, '.enc-tree [data-line="' + id + '"] button[title="Turn ' + turn + '"]');
      await page.waitFor('document.querySelector(\'.enc-tree .active[data-line="' + id + '"]\') && app.curRoom.battle.turn === ' + turn + ' && app.curRoom.battle.atQueueEnd');
    };
    await jump(1,2);
    const cursor = await tree();
    check(cursor.turn === 2 && cursor.lines[0].last === 4 && cursor.lines[1].turn === 4, 'browsing a shared turn keeps both futures and independent cursors');
    await jump(1,4);
    await jump(2,4);
    await history('z');
    await page.evaluate('new Promise(resolve => setTimeout(resolve,300))');
    check(JSON.stringify((await page.evaluate(`encoreable.exportLog(${edited.n})`)).inputLog) === JSON.stringify(played.inputLog),
      'forking the current decision preserves the edited log without inheriting undo history');
    await click(page,'[data-line="2"] [data-op=rename]');
    await page.waitFor('document.activeElement.matches(".enc-label input")');
    await page.send('Input.insertText',{text:'Switch'});
    await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',windowsVirtualKeyCode:13});
    await page.waitFor('encoreable.branches()[0].lines[1].name==="Switch"');
    await click(page,'[data-line="1"] [data-op=rename]');
    await page.send('Input.insertText',{text:'Discard me'});
    await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',windowsVirtualKeyCode:27});
    check((await tree()).active === 2 && (await tree()).lines[0].name === cursor.lines[0].name &&
      await page.evaluate('!document.querySelector(".enc-label input")'), 'Escape cancels an inline rename without switching branches');
    await hover('[data-line="2"] [data-op=select]');
    await click(page,'[data-line="2"] [data-op=delete]');
    await page.waitFor('encoreable.branches()[0].lines.length===1 && document.querySelector("[data-op=restore]")');
    await op('restore');
    await page.waitFor('encoreable.branches()[0].lines.length===2 && document.querySelectorAll(".enc-tree section").length===2');
    check((await tree()).active === 2 && (await tree()).lines[1].name === 'Switch' && (await tree()).rooms.length === 1,
      'restore brings the renamed line back in the same room');
    await click(page,from(1,2));
    await page.waitFor('encoreable.branches()[0].active===3 && app.curRoom.battle.turn===2 && document.querySelector(".enc-tree [data-line=\\"3\\"]")');
    const timeline = await tree();
    check(timeline.lines.find(l=>l.id===3).last===2 && timeline.lines.filter(l=>l.id!==3).every(l=>l.turn===4 && l.last===4) &&
      await page.evaluate(`!!document.querySelector('[data-line="3"] .enc-join') && !!app.curRoom.request.active`),
      'one click on an inactive branch starts a playable earlier decision without moving or truncating either source');
    await click(page,from(2,4));
    await page.waitFor('document.querySelector(\'.enc-tree .active[data-line="4"]\') && app.curRoom.battle.atQueueEnd');
    check(await page.evaluate(`document.querySelectorAll('.enc-tree [data-op=turn]').length === 7 &&
      document.querySelectorAll('.enc-tree .enc-join').length === 3 &&
      document.querySelector('[data-line="2"] [data-op=select]').title === 'Switch'`),
      'a nested split preserves the name and adds just the new decision');
    await op('tree');
    const fork = await page.evaluate(`(async () => {
      const call = encoreable.call;
      const origin = ${JSON.stringify(recording.inputLog.join('\n'))};
      const {key} = await call('branch',origin,1,{seed:'sodium,183fe85d4e7dd62f7e57a94601229f6d'});
      await call('rngCommand',key,'force maxdmg any',['local-p1','local-p2']);
      await call('choose',key,'p1','move heatwave mega, move protect');
      await call('choose',key,'p2','move protect, move hypervoice');
      const {teams,token,turn} = await call('draftModel',key);
      const context = {origin,start:1,token};
      const source = {sets:structuredClone(teams),known:[true,true]};
      const supplied = {start:1,token,inference:{complete:true,source}};
      const before = await call('draftCheck',supplied,teams,false);
      teams[0][0].evs.hp--;
      const after = await call('draftCheck',supplied,teams,false);
      const fit = await call('draftCheck',context,teams);
      teams[0][0].moves[1]='Air Slash';
      const rewind = await call('draftCheck',context,teams);
      const back = await call('applyDraft',key,token,rewind);
      await call('choose',back.key,'p1','move airslash +1 mega, move protect');
      const advanced = await call('choose',back.key,'p2','move protect, move hypervoice');
      await call('choose',key,'p1','move protect, move protect');
      let stale=false;
      try { await call('applyDraft',key,token,fit); } catch { stale=true; }
      const other = await call('branch',origin,1,{seed:'sodium,183fe85d4e7dd62f7e57a94601229f6d'});
      await call('rngCommand',other.key,'force maxdmg any',['local-p1','local-p2']);
      await call('choose',other.key,'p1','move heatwave mega, move earthquake');
      await call('choose',other.key,'p2','move protect, move hypervoice');
      await call('choose',other.key,'p2','pass, switch 3');
      const battle = await call('draftModel',other.key);
      const change = async (stat,nature) => {
        const sets = structuredClone(battle.teams);
        sets[0][5].evs[stat]=0;
        sets[0][5].nature=nature;
        return call('draftCheck',{origin,start:1,token:battle.token},sets);
      };
      const ko = await change('atk','Modest');
      const order = await change('spe','Brave');
      return {turn,fit,rewind,ko,order,alternative:advanced.turn,stale,
        scopes:before.originalBounds && !after.originalBounds && after.state === 'fit'};
    })()`);
    check(fork.turn === 2 && fork.fit.state === 'fit' && fork.fit.turn === 2 &&
      fork.fit.inputLog.includes('>rng force') && fork.fit.inputLog.includes('>reseed'), 'verified draft retains played choices, reseed and RNG force rules');
    check(fork.fit.hp?.turn === 1 && fork.fit.hp.expected !== fork.fit.hp.actual && !fork.fit.hp.message.includes('|'), 'numerical HP differences carry forward without a rewind');
    check(fork.scopes, 'changing a supplied set puts its conditional stat proofs aside and verifies the new battle');
    check(fork.rewind.state === 'rewind' && fork.rewind.turn === 1 && !fork.rewind.causes.length && fork.alternative === 2, 'a refused continuation choice returns to the affected turn with another choice playable');
    check(fork.ko.turn === 1 && fork.ko.state === 'rewind' && fork.ko.message.includes('fainted') && !fork.ko.message.includes('|'), 'a lost KO is shown before the later refused replacement');
    check(fork.order.turn === 1 && fork.order.state === 'rewind' && fork.order.message.includes('Garchomp used Earthquake') && fork.order.message.includes('Charizard used Heat Wave') && !fork.order.message.includes('|'), 'a changed action order returns to the first changed turn');
    check(fork.stale, 'a pending choice invalidates the Apply token even before the input log changes');
    check(leaks.length === 0, 'team editing sends no analysis-room messages to Showdown');
    page.close();
  } finally {
    await chrome.close();
  }
  return failures === 0;
}
