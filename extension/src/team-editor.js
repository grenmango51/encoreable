/** Two Showdown-style team exports, shared by setup and Edit teams in a branch. */
import { STAT_IDS as STATS } from '../../scripts/lib/inference/knowledge.mjs';
const LABELS = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];

const CSS = `
.enc-team-dialog { width:min(1160px,calc(100vw - 48px)); max-height:calc(100vh - 48px); padding:0; border:1px solid #888; border-radius:6px; background:#f5f5f5; color:#222; box-shadow:0 6px 30px #0005; font:13px Verdana,sans-serif; }
.enc-team-dialog::backdrop { background:#0005; }
.enc-team-dialog header { padding:14px 18px 10px; border-bottom:1px solid #bbb; background:linear-gradient(#fff,#e8e8e8); }
.enc-team-dialog h2 { margin:0 0 6px; font-size:17px; }
.enc-team-dialog p { margin:6px 0; line-height:1.5; }
.enc-team-dialog .enc-team-source { color:#555; overflow-wrap:anywhere; }
.enc-team-dialog nav { display:flex; gap:6px; margin-top:12px; }
.enc-team-dialog nav button[aria-pressed=true] { background:#dce9f6; border-color:#54769b; color:#173b60; }
.enc-team-dialog .enc-team-help { padding:8px 18px 0; min-height:36px; }
.enc-team-dialog .enc-team-panes { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:14px; padding:8px 18px 14px; }
.enc-team-dialog label { display:block; font-weight:bold; margin-bottom:7px; }
.enc-team-dialog textarea { display:block; box-sizing:border-box; width:100%; height:min(470px,52vh); min-height:160px; resize:vertical; padding:8px; border:1px solid #8e9eab; border-radius:3px; background:#fff; color:#111; font:13px/1.4 monospace; white-space:pre; tab-size:2; }
.enc-import-dialog select { width:100%; padding:5px; font:inherit; }
.enc-import-dialog .enc-team-source { min-height:2lh; }
.enc-import-dialog textarea { height:min(410px,44vh); }
.enc-team-dialog textarea:focus { outline:2px solid #6c9bd2; outline-offset:0; }
.enc-team-dialog textarea[readonly] { background:#fafafa; color:#444; white-space:pre-wrap; }
.enc-team-dialog footer { display:flex; align-items:center; gap:8px; padding:10px 18px; border-top:1px solid #bbb; background:#eee; }
.enc-team-dialog .enc-team-status { flex:1; white-space:pre-wrap; max-height:100px; overflow:auto; line-height:1.5; }
.enc-team-dialog .enc-team-error { color:#9b2323; }
.enc-team-toolbar { position:sticky; top:0; z-index:2; padding:6px 8px; text-align:left; border-bottom:1px solid #ccc; background:#f5f5f5; }
.enc-team-dialog [hidden] { display:none; }
.enc-team-toolbar button + button { margin-left:6px; }
.enc-pin-panel { padding:0 18px 14px; }
.enc-pin-panel fieldset { display:flex; flex-wrap:wrap; align-items:end; gap:8px; border:0; margin:0; padding:0; }
.enc-pin-panel label { margin:0; }
.enc-pin-panel select { display:block; margin-top:4px; font:inherit; }
.enc-pin-panel .enc-pin-stats { display:flex; gap:6px; }
.enc-pin-panel textarea { height:145px; min-height:0; margin-top:8px; }
.enc-pin-panel .enc-pin-actions { display:flex; gap:8px; margin:8px 0; }
.enc-pin-panel table { width:100%; table-layout:fixed; border-collapse:collapse; text-align:left; font-size:12px; }
.enc-pin-panel th,.enc-pin-panel td { padding:4px 6px; border-bottom:1px solid #8885; }
.enc-pin-panel th:first-child { width:19%; }
.enc-pin-panel thead,.enc-pin-panel tbody th[colspan] { background:#8882; }
.enc-pin-panel td.enc-pin-narrowed { color:#145394; font-weight:bold; }
.dark .enc-team-dialog { color:#ddd; background:#252525; }
.dark .enc-team-dialog header,.dark .enc-team-dialog footer,.dark .enc-team-toolbar { background:#333; border-color:#555; }
.dark .enc-team-dialog textarea { color:#eee; background:#171717; border-color:#666; }
.dark .enc-team-dialog textarea[readonly] { background:#222; }
.dark .enc-team-dialog .enc-team-source { color:#bbb; }
.dark .enc-pin-panel td.enc-pin-narrowed { color:#a3ceff; }
@media(max-width:650px) { .enc-team-dialog { width:calc(100vw - 20px); max-height:calc(100vh - 20px); } .enc-team-dialog .enc-team-panes { grid-template-columns:1fr; } .enc-team-dialog textarea { height:220px; } .enc-team-dialog footer { flex-wrap:wrap; } .enc-team-dialog .enc-team-status { flex-basis:100%; } }
`;

function setupPins(dialog, b, model, call) {
  const team = b.panel?.pokemon || [];
  const complete = b.inference?.complete;
  const candidates = model.sets && team.filter(p => p.inferred && p.values &&
    (!complete || STATS.every(stat => p.values[stat].length)));
  if (!candidates?.length) return false;
  const panel = dialog.querySelector('.enc-pin-panel');
  panel.innerHTML = `<fieldset>
    <label>Pokémon<select data-pin-pokemon></select></label>
    <label>Assumption<select data-pin-mode><option value="spread">${model.training.evs ? 'EVs' : 'Stat Points'}</option><option value="set">Whole set</option></select></label>
    <div class="enc-pin-stats">${STATS.map((stat, i) => `<label>${LABELS[i]}<select data-stat="${stat}"></select></label>`).join('')}</div>
    </fieldset><textarea aria-label="Set to pin" spellcheck="false" hidden></textarea>
    <div class="enc-pin-actions"><button type="button" class="button" data-pin-run>Check pin</button>
    <button type="button" class="button" data-pin-clear disabled>Clear pin</button></div>
    <p role="status" aria-live="polite"></p><table aria-label="Stat ranges"></table>`;
  const picker = panel.querySelector('[data-pin-pokemon]');
  for (const p of candidates) picker.add(new Option(`${p.name} · ${model.players[Number(p.side[1]) - 1]}`, p.id));
  const mode = panel.querySelector('[data-pin-mode]');
  const stats = panel.querySelector('.enc-pin-stats');
  const selectors = [...stats.querySelectorAll('select')];
  const area = panel.querySelector('textarea');
  const run = panel.querySelector('[data-pin-run]');
  const clear = panel.querySelector('[data-pin-clear]');
  const status = panel.querySelector('[role=status]');
  const table = panel.querySelector('table');
  const fieldset = panel.querySelector('fieldset');
  const selected = () => candidates.find(p => p.id === picker.value);
  let spread;
  const rangeText = ranges => STATS.map((stat, i) => {
    const r = ranges[stat];
    return `${r ? r.min === r.max ? r.min : `${r.min}–${r.max}` : '?'} ${LABELS[i]}`;
  }).join(' / ');
  const row = (parent, cells) => {
    const tr = parent.insertRow();
    for (const [tag, value] of cells) {
      const el = document.createElement(tag);
      el.textContent = value;
      tr.append(el);
    }
    return tr;
  };
  function showRanges(result) {
    table.replaceChildren();
    row(table.createTHead(), [['th', 'Pokémon'], ['th', complete ? 'Unconditioned' : 'Original (incomplete)'],
      ...(result ? [['th', 'With pin']] : [])]);
    for (const [s, player] of model.players.entries()) {
      const body = table.createTBody();
      row(body, [['th', player]]).cells[0].colSpan = result ? 3 : 2;
      for (const p of team.filter(p => p.side === `p${s + 1}`)) {
        const base = rangeText(p.ranges || (p.unrecorded ? {} :
          Object.fromEntries(STATS.map(stat => [stat, { min: p.used[stat], max: p.used[stat] }]))));
        const ranges = result?.pokemon.find(other => other.id === p.id)?.ranges;
        const conditioned = ranges ? rangeText(ranges) : 'Pinned';
        const tr = row(body, [['th', p.name], ['td', base], ...(result ? [['td', conditioned]] : [])]);
        if (complete && ranges && conditioned !== base) tr.cells[2].className = 'enc-pin-narrowed';
      }
    }
  }
  function resetResult() {
    status.textContent = '';
    clear.disabled = true;
    showRanges();
  }
  function showStats() {
    const remaining = model.training.budget - STATS.reduce((total, stat) => total + spread[stat], 0);
    for (const select of selectors) {
      const stat = select.dataset.stat;
      const values = complete ? selected().values[stat]
        : Array.from({ length: Math.min(model.training.cap + 1, spread[stat] + remaining + 1) }, (_, value) => value);
      select.replaceChildren(...values.map(value => new Option(value, value)));
      select.value = spread[stat];
    }
  }
  function prepare() {
    const p = selected();
    spread = complete ? b.sliders?.[p.id]?.spread || (p.usedFits ? p.used : p.spread) : p.used;
    const [side, i] = p.id.split(':');
    area.value = model.sets[Number(side[1]) - 1][Number(i)];
    showStats();
    resetResult();
  }
  picker.addEventListener('change', prepare);
  mode.addEventListener('change', () => {
    stats.hidden = mode.value === 'set';
    area.hidden = mode.value !== 'set';
    if (mode.value === 'set') {
      area.value = area.value.replace(/^EVs: .*$/m, `EVs: ${STATS.map((stat, i) => `${spread[stat]} ${LABELS[i]}`).join(' / ')}`);
    }
    resetResult();
  });
  stats.addEventListener('change', async ({ target }) => {
    resetResult();
    if (!complete) {
      spread = { ...spread, [target.dataset.stat]: Number(target.value) };
      showStats();
      return;
    }
    fieldset.disabled = run.disabled = true;
    try {
      const found = await call('spreadMove', b.panel.handle, picker.value, target.dataset.stat, target.value, spread);
      if (found) spread = found.spread;
    } catch (err) {
      status.textContent = err.message;
    } finally {
      for (const select of selectors) select.value = spread[select.dataset.stat];
      fieldset.disabled = run.disabled = false;
    }
  });
  area.addEventListener('input', resetResult);
  clear.addEventListener('click', resetResult);
  run.addEventListener('click', async () => {
    fieldset.disabled = run.disabled = area.disabled = true;
    resetResult();
    status.textContent = `Checking ${selected().name} against the original replay…`;
    try {
      const pin = { id: picker.value, ...(mode.value === 'set' ? { text: area.value } : { evs: spread }) };
      const result = await call('conditionReplay', b.inference, pin);
      if (result.status === 'witnessed') {
        showRanges(result);
        status.textContent = `Replay witness found for ${selected().name}.` +
          (b.inference.combined ? ' The ranges also keep the original bounds from the other games.' : '');
      } else {
        status.textContent = (result.status === 'contradicted' ? 'Contradicted. ' : 'Unverified. ') + result.message;
      }
    } catch (err) {
      status.textContent = (err.message || String(err)).replace(/\n\s+at[\s\S]*$/, '').replace(/^Error:\s*/, '');
    } finally {
      clear.disabled = false;
      fieldset.disabled = run.disabled = area.disabled = false;
    }
  });
  prepare();
  return true;
}

/** The team text stays in the play tab. Validate and rebuild before closing
 * the dialog so a pasted export survives a mismatch or a parse error. */
export function importTeams({ id, turn, players, preview, choices, build }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'enc-team-dialog enc-import-dialog';
  dialog.setAttribute('aria-labelledby', 'enc-import-title');
  dialog.innerHTML = `<header><h2 id="enc-import-title"></h2><p class="enc-team-source"></p></header>
    <p class="enc-team-help">Paste a Showdown export or choose a saved team. Leave either side blank to infer its sets from the replay.</p>
    <div class="enc-team-panes"></div>
    <footer><span class="enc-team-status" role="status" aria-live="polite"></span>
      <button type="button" class="button" data-action="cancel">Cancel</button>
      <button type="button" class="button" data-action="import"><strong>Rebuild and play</strong></button>
    </footer>`;
  dialog.querySelector('h2').textContent = `Import teams · Turn ${turn}`;
  dialog.querySelector('.enc-team-source').textContent = id;
  const status = dialog.querySelector('.enc-team-status');
  const read = ['p1', 'p2'].map((side, i) => {
    const section = document.createElement('section');
    const label = document.createElement('label');
    label.textContent = players[i] || side;
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Team for ' + label.textContent);
    select.add(new Option('Paste an export or infer', ''));
    choices.forEach((team, j) => select.add(new Option(team.name || 'Team ' + (j + 1), String(j))));
    select.hidden = !choices.length;
    const desc = document.createElement('p');
    desc.className = 'enc-team-source';
    desc.textContent = preview[side].join(' · ') || 'No team preview';
    const area = document.createElement('textarea');
    area.id = label.htmlFor = 'enc-import-' + side;
    area.spellcheck = false;
    area.placeholder = 'Infer from the replay';
    select.onchange = () => { area.hidden = !!select.value; };
    section.append(label, select, desc, area);
    dialog.querySelector('.enc-team-panes').append(section);
    return () => select.value ? { packed: choices[select.value].team }
      : area.value.trim() ? { text: area.value.trim() } : null;
  });
  return new Promise(resolve => {
    let busy = false;
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(null); }, { once: true });
    dialog.addEventListener('input', () => {
      if (!busy) { status.textContent = ''; status.classList.remove('enc-team-error'); }
    });
    dialog.querySelector('[data-action=cancel]').onclick = () => dialog.close();
    dialog.querySelector('[data-action=import]').onclick = async () => {
      if (busy) return;
      busy = true;
      status.classList.remove('enc-team-error');
      status.textContent = 'Checking sets and rebuilding the replay…';
      const controls = [...dialog.querySelectorAll('textarea, select, button')];
      controls.forEach(c => { c.disabled = true; });
      try {
        const result = await build(read.map(get => get()));
        resolve(result);
        dialog.close();
      } catch (e) {
        status.textContent = e.message.split('\n    at ')[0];
        status.classList.add('enc-team-error');
        controls.forEach(c => { c.disabled = false; });
        busy = false;
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** DOM text and textarea.value keep team exports out of HTML interpolation. */
export function installTeamEditor({ call, apply }) {
  let active = null;
  const drafts = new Map();
  const style = document.createElement('style');
  style.textContent = CSS;
  (document.head || document.documentElement).append(style);

  async function open(b, initialView = 'sets') {
    if (active) { active.focus(); return; }
    const model = await call('teamEditor', b.key, b.inference, b.evidence);
    if (active) { active.focus(); return; }
    const priorFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    active = dialog;
    dialog.className = 'enc-team-dialog';
    dialog.setAttribute('aria-labelledby', 'enc-team-title');
    dialog.innerHTML = `<header><h2 id="enc-team-title">Edit teams · Turn ${model.turn}</h2>
      <p class="enc-team-source"></p><nav aria-label="Team view">
      <button type="button" class="button" data-view="sets" aria-pressed="true">Sets to test</button>
      <button type="button" class="button" data-view="evidence" aria-pressed="false">Replay evidence</button>
      <button type="button" class="button" data-view="pin" aria-pressed="false" hidden>Pin a Pokémon</button>
      </nav></header><p class="enc-team-help"></p><div class="enc-team-panes">
      <section><label for="enc-team-p1"></label><textarea id="enc-team-p1" spellcheck="false" wrap="off"></textarea></section>
      <section><label for="enc-team-p2"></label><textarea id="enc-team-p2" spellcheck="false" wrap="off"></textarea></section>
      </div><section class="enc-pin-panel" hidden></section><footer><span class="enc-team-status" role="status" aria-live="polite"></span>
      <button type="button" class="button" data-action="reset">Reset edits</button>
      <button type="button" class="button" data-action="cancel">Back to battle</button>
      <button type="button" class="button" data-action="apply"><strong>Apply and resume</strong></button></footer>`;
    dialog.querySelector('.enc-team-source').textContent = b.source || 'Encoreable analysis';
    const panes = dialog.querySelector('.enc-team-panes');
    const areas = [...panes.querySelectorAll('textarea')];
    const labels = [...panes.querySelectorAll('label')];
    const canPin = setupPins(dialog, b, model, call);
    dialog.querySelector('[data-view=pin]').hidden = !canPin;
    labels.forEach((label, i) => { label.textContent = `${i ? 'Right' : 'Left'} team · ${model.players[i]}`; });
    const saved = drafts.get(b.n);
    let edited = saved?.token === model.token ? saved.teams.slice() : model.teams.slice();
    let view = initialView === 'pin' && canPin ? 'pin' : 'sets';
    let busy = false;
    let applied = false;
    const status = dialog.querySelector('.enc-team-status');
    const applyButton = dialog.querySelector('[data-action=apply]');
    const resetButton = dialog.querySelector('[data-action=reset]');
    const remember = () => {
      if (view === 'sets') edited = areas.map(area => area.value);
      drafts.set(b.n, { token: model.token, teams: edited.slice() });
    };
    const render = () => {
      panes.hidden = view === 'pin';
      dialog.querySelector('.enc-pin-panel').hidden = view !== 'pin';
      areas.forEach((area, i) => { area.value = (view === 'sets' ? edited : model.evidence)[i]; area.readOnly = view !== 'sets'; area.wrap = view === 'sets' ? 'off' : 'soft'; });
      dialog.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
      dialog.querySelector('.enc-team-help').textContent = view === 'sets'
        ? (model.training.evs ? 'Edit EVs, IVs and natures in Showdown format. ' : 'EVs are Champions Stat Points. IVs stay at 31. ') +
          'Apply opens a new branch after verifying the visible history. ' +
          (model.hiddenRoster ? 'Unseen slots are guesses. You can replace their species.' : 'Inferred sets include guesses.')
        : view === 'pin' ? 'Hold one Pokémon fixed and check what the replay leaves possible for the others.'
          : 'Ranges include possibilities the replay could not rule out. Some combinations may still be impossible. Testing a set keeps this evidence unchanged.';
      applyButton.disabled = view !== 'sets' || busy;
      resetButton.disabled = view !== 'sets' || busy;
      status.hidden = applyButton.hidden = resetButton.hidden = view === 'pin';
    };
    dialog.addEventListener('click', async event => {
      const button = event.target.closest('button');
      if (!button || busy) return;
      if (button.dataset.view) { remember(); view = button.dataset.view; render(); return; }
      if (button.dataset.action === 'reset') { edited = model.teams.slice(); render(); remember(); return; }
      if (button.dataset.action === 'cancel') { dialog.close(); return; }
      if (button.dataset.action !== 'apply') return;
      remember();
      busy = true;
      dialog.setAttribute('aria-busy', 'true');
      dialog.querySelectorAll('button, textarea').forEach(el => { el.disabled = true; });
      status.classList.remove('enc-team-error');
      status.textContent = 'Checking teams and rebuilding the preceding turns…';
      try {
        const result = await apply(b, edited, model.token);
        if (!result.ok) throw new Error(result.message);
        drafts.delete(b.n);
        applied = true;
        busy = false;
        dialog.close();
      } catch (err) {
        status.textContent = (err.message || String(err)).replace(/\n\s+at[\s\S]*$/, '').replace(/^Error:\s*/, '');
        status.classList.add('enc-team-error');
        busy = false;
        dialog.removeAttribute('aria-busy');
        dialog.querySelectorAll('button, textarea').forEach(el => { el.disabled = false; });
        render();
      }
    });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      if (!applied) remember();
      dialog.remove(); active = null;
      if (priorFocus?.isConnected) priorFocus.focus();
    }, { once: true });
    document.body.append(dialog);
    render();
    dialog.showModal();
    (view === 'pin' ? dialog.querySelector('[data-pin-pokemon]') : areas[0]).focus();
    areas[0].setSelectionRange(0, 0);
    areas.forEach(area => { area.scrollTop = 0; });
  }

  /** Toolbar is outside the controls Showdown replaces after every choice. */
  function attach(b, room) {
    if (!room?.el || room.el.querySelector('.enc-team-toolbar')) return;
    const bar = document.createElement('div');
    bar.className = 'enc-team-toolbar';
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'button'; button.textContent = 'Edit teams';
    button.addEventListener('click', () => open(b).catch(err => {
      button.title = err.message; console.error('[encoreable] team editor:', err);
    }));
    bar.append(button);
    if (b.inference?.source && b.panel?.pokemon.some(p => p.inferred && STATS.every(stat => p.values?.[stat].length))) {
      const pin = document.createElement('button');
      pin.type = 'button'; pin.className = 'button'; pin.textContent = 'Pin a Pokémon';
      pin.addEventListener('click', () => open(b, 'pin').catch(err => {
        pin.title = err.message; console.error('[encoreable] team editor:', err);
      }));
      bar.append(pin);
    }
    const log = room.el.querySelector('.battle-log');
    (log || room.el).prepend(bar);
  }
  return { open, attach };
}
