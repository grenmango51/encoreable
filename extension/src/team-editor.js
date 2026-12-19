/** One draft across both native rooms. No editor control writes to a live battle. */
import { BUDGET, SPAN, STAT_IDS as STATS } from '../../scripts/lib/inference/knowledge.mjs';
import { statSources } from './spread-panel.js';

const labels = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };
const colors = { fit: '#258450', linked: '#d8a014', rewind: '#df631e', excluded: '#787e85', pending: '#dce6f2' };
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const get = (teams, id) => teams[+id[1] - 1][+id.slice(3)];
const remaining = set => BUDGET - STATS.reduce((n, k) => n + set.evs[k], 0);
const formatError = err => String(err.message || err).split(/\n\s+at /)[0].replace(/^Error: /, '');
const CSS = `
.enc-team-toolbar { position:sticky; top:0; z-index:3; padding:5px 8px; background:#e9eff5; border-bottom:1px solid #acbac8; text-align:left }
.enc-team-toolbar small { color:#405977; margin-left:8px }
.enc-team-dialog { padding:0; border:1px solid #8295a9; border-radius:9px; color:#22354b; background:#e8eef5; font:13px/1.45 Verdana,sans-serif; width:654px; max-width:calc(100vw - 20px); max-height:calc(100dvh - 28px); box-shadow:0 12px 42px #162b4755; overflow:hidden; }
.enc-team-dialog[open] { display:flex; flex-direction:column }
.enc-team-dialog::backdrop { background:#10233b47 }
.enc-team-dialog * { box-sizing:border-box }
.enc-team-dialog button { cursor:pointer; font:inherit }
.enc-team-dialog button:disabled { cursor:default; opacity:.6 }
.enc-team-dialog header, .enc-legend, .enc-head, .enc-actions { display:flex; align-items:center; flex-wrap:wrap; gap:7px }
.enc-team-dialog header { padding:10px 12px; background:linear-gradient(white,#e4e9ef); border-bottom:1px solid #bbc6d1; flex:none }
.enc-team-dialog .button { padding:5px 9px; font-size:12px }
.enc-team-dialog .enc-apply { background:#2e659c; color:white; text-shadow:none; border-color:#214b77; font-weight:bold }
.enc-team-dialog .enc-review { position:absolute; z-index:5; left:10px; top:39px; padding:12px; background:#172e47; color:white; border-radius:6px; width:min(440px,90%); font-size:12px; box-shadow:0 4px 14px #0004; max-height:55dvh; overflow:auto; white-space:pre-wrap }
.enc-apply-wrap:not(:hover):not(:focus-within) .enc-review { display:none }
.enc-team-dialog .enc-content { min-height:0; overflow:auto; overscroll-behavior:contain }
.enc-team-dialog main { display:flex; align-items:stretch; min-height:360px; width:max-content; min-width:100% }
.enc-team-dialog nav { width:175px; padding:7px; background:#f6f9fc; border-right:1px solid #c1ccda }
.enc-team-dialog nav strong { display:block; font-size:11px; margin:5px; overflow-wrap:anywhere; color:#465e77 }
.enc-team-dialog nav button { display:flex; align-items:center; width:100%; min-height:30px; text-align:left; color:inherit; border:1px solid transparent; border-radius:5px; background:transparent; padding:0 4px; font-size:12px }
.enc-team-dialog nav button:hover { background:#e9f1fb }
.enc-team-dialog nav [aria-pressed=true] { border-color:#7ba2c7; background:#dcecff; font-weight:bold }
.enc-team-dialog nav i, .enc-head i { width:40px; height:30px; display:inline-block; flex:none }
.enc-team-dialog nav .modified::after { content:'•'; color:#276aa4; font-weight:bold; margin-left:auto }
.enc-team-dialog .enc-chain { display:flex; align-items:center; justify-content:center; padding:12px; gap:14px; flex:auto }
.enc-team-dialog .enc-column { display:grid; gap:12px }
.enc-team-dialog article { width:448px; border:1px solid #adbdcd; border-radius:7px; box-shadow:0 2px 3px #162b470d; background:white; padding:10px 13px }
.enc-head { margin-bottom:8px }
.enc-head strong { font-size:15px }
.enc-team-dialog small { color:#506781; font-size:11px }
.enc-head b { margin-left:auto; color:#235e89; font-size:12px }
.enc-team-dialog .enc-row { display:grid; grid-template-columns:37px 43px 1fr 44px; align-items:center; gap:8px; padding:4px 3px; border-radius:4px; font-variant-numeric:tabular-nums }
.enc-team-dialog .enc-row:focus-within,.enc-team-dialog .enc-row:hover { background:#e9f2fe }
.enc-team-dialog .enc-row.related { background:#fff1be }
.enc-team-dialog .enc-row output { text-align:right; font-weight:bold }
.enc-team-dialog input[type=range] { width:100%; min-width:0; margin:0; appearance:none; cursor:pointer; background:transparent; height:22px }
.enc-team-dialog input[type=range]::-webkit-slider-runnable-track { height:8px; border-radius:4px; background:var(--track,#dce6f2); box-shadow:inset 0 0 0 1px #0002 }
.enc-team-dialog input[type=range]::-webkit-slider-thumb { appearance:none; width:13px; height:18px; margin-top:-5px; border:1px solid #5b6d84; border-radius:4px; background:var(--thumb,linear-gradient(white,#c8d6e5)); box-shadow:0 1px 2px #0003 }
.enc-team-dialog input:not([type=range]),.enc-team-dialog select,.enc-team-dialog textarea { min-width:0; font:inherit; font-size:12px; color:#203650; border:1px solid #abbccc; border-radius:4px; padding:4px; background:#fff; width:100% }
.enc-team-dialog input[type=number] { text-align:center; appearance:textfield }
.enc-team-dialog input::-webkit-inner-spin-button { appearance:none }
.enc-team-dialog .enc-pair { display:grid; grid-template-columns:1fr 1fr; gap:5px 10px; align-items:center; margin:5px 0 }
.enc-team-dialog .enc-pair label { font-size:11px; color:#465e77 }
.enc-team-dialog details { margin-top:8px }
.enc-team-dialog summary { cursor:pointer; color:#255c91; font-weight:bold; font-size:12px }
.enc-team-dialog .enc-evidence { margin:9px 0 0; border-top:1px solid #dae2ec; padding-top:7px; font-size:11px; max-height:178px; overflow:auto; line-height:1.55; overflow-wrap:anywhere }
.enc-team-dialog .enc-evidence div+div { margin-top:4px }
.enc-team-dialog .enc-status { padding:8px 12px; color:#234766; font-size:12px; overflow-wrap:anywhere; background:#f6f9fc; border-bottom:1px solid #c1ccda; max-height:18dvh; overflow:auto; flex:none }
.enc-team-dialog .enc-status[data-state=rewind],.enc-team-dialog .enc-status[data-state=error] { color:#993c0a; background:#fff0e5 }
.enc-team-dialog .enc-status[data-state=linked] { background:#fff1be; color:#624000 }
.enc-team-dialog .enc-status[data-state=fit] { background:#e2f6ec; color:#1e6345 }
.enc-legend { padding:8px 12px; background:#f8fafc; border-top:1px solid #c1ccda; color:#34506d; font-size:11px; gap:6px 12px; flex:none }
.enc-legend i { width:10px; height:10px; display:inline-block; border-radius:50%; margin-right:4px }
.enc-team-dialog .enc-io { padding:12px; background:white }
.enc-team-dialog textarea { height:200px; margin:6px 0; font-family:monospace }
.enc-team-dialog pre { white-space:pre-wrap; font-size:12px; color:#34506d }
@media(max-width:670px) {
  .enc-team-dialog main { display:block; width:100% }
  .enc-team-dialog nav { width:100%; display:flex; overflow:auto; align-items:center; gap:3px }
  .enc-team-dialog nav button { flex:none; width:auto; padding:3px 6px; white-space:nowrap }
  .enc-team-dialog nav strong { min-width:max-content }
  .enc-team-dialog .enc-chain { width:max-content; padding:7px; gap:7px }
  .enc-team-dialog .enc-chain:has(.enc-column:only-child) { width:100% }
  .enc-team-dialog .enc-column:only-child { width:100%; min-width:0 }
  .enc-team-dialog .enc-column:only-child article { width:100% }
  .enc-team-dialog header [data-action=io] { font-size:0 !important }
  .enc-team-dialog header [data-action=io]::after { content:'Team text'; font-size:11px }
  .enc-team-dialog header span[style] { display:none }
  .enc-team-dialog .enc-legend { font-size:10px }
  .enc-team-dialog article { width:calc(100vw - 37px); padding:8px }
  .enc-team-dialog .enc-row { gap:3px }
  .enc-team-dialog header,.enc-legend { padding:6px; gap:5px }
  .enc-team-dialog header .button { padding:4px 6px; font-size:11px }
}
`;

function diff(teams, original) {
  const changes = [];
  teams.forEach((team, s) => team.forEach((set, i) => {
    const old = original[s][i];
    const lines = [];
    function compare(name, a, b) {
      if ((a ?? '') !== (b ?? '')) lines.push(name + ' ' + (a || '–') + ' → ' + (b || '–'));
    }
    for (const stat of STATS) if (set.evs[stat] !== old.evs[stat]) lines.push(labels[stat] + ' ' + old.evs[stat] + ' → ' + set.evs[stat]);
    for (const key of new Set([...Object.keys(set), ...Object.keys(old)])) {
      if (key === 'moves' || key === 'evs' || key === 'ivs') continue;
      compare(key, old[key], set[key]);
    }
    for (let j = 0; j < Math.max(old.moves.length, set.moves.length); j++) compare('Move ' + (j + 1), old.moves[j], set.moves[j]);
    if (lines.length) changes.push({ id: 'p' + (s + 1) + ':' + i, text: 'P' + (s + 1) + ' · ' + set.species + '\n' + lines.join('\n') });
  }));
  return changes;
}

function track(states) {
  return 'linear-gradient(to right,' + Array.from({ length: SPAN }, (_, i) =>
    (colors[states[i]] || colors.pending) + ' ' + Math.max(0, (i - .5) / 32 * 100) + '% ' + Math.min(100, (i + .5) / 32 * 100) + '%').join(',') + ')';
}

export function installTeamEditor({ call, analyst, apply }) {
  let active;
  function attach(b, room) {
    if (!room?.el || room.el.querySelector('.enc-team-toolbar')) return;
    if (!document.getElementById('enc-team-style')) {
      const style = document.createElement('style');
      style.id = 'enc-team-style';
      style.textContent = CSS;
      document.head.append(style);
    }
    const bar = document.createElement('div');
    bar.className = 'enc-team-toolbar';
    bar.innerHTML = '<button class="button">Edit teams</button><small>Branch ' + b.n + ' · from turn ' + b.start + '</small>';
    if (b.placeholders) bar.querySelector('small').textContent += ' · ' + b.placeholders;
    bar.querySelector('button').onclick = () => open(b, room.id.slice(-2)).catch(err => {
      bar.querySelector('small').textContent = formatError(err);
    });
    (room.el.querySelector('.battle-log') || room.el).prepend(bar);
  }

  async function open(b, side = 'p1') {
    if (active) return;
    const model = await call('draftModel', b.key);
    if (active) return;
    const { token, turn } = model;
    const context = { token, start: b.start, origin: b.origin, inference: b.inference };
    let teams = structuredClone(model.teams);
    let primary = side + ':0';
    let selected = primary;
    let version = 0;
    let lastStat = 'hp';
    let timer, scanTimer, running, worker, verified, proposal, impact, useBounds, busy = false;
    const locks = {}, edges = new Map(), scans = new Map();
    const dialog = active = document.createElement('dialog');
    dialog.className = 'enc-team-dialog';
    dialog.setAttribute('aria-label', 'Edit teams');
    dialog.innerHTML = `
      <header>
        <span class="enc-apply-wrap" tabindex="0" aria-describedby="enc-review"><button class="button enc-apply" data-action="apply" disabled>Apply</button><span class="enc-review" id="enc-review"></span></span>
        <button class="button" data-action="auto">Autocomplete</button>
        <button class="button" data-action="io">Import / export</button>
        <span style="flex:1"></span>
        <button class="button" data-action="reset">Reset</button>
        <button class="button" data-action="cancel">Cancel</button>
      </header>
      <div class="enc-status" role="status"></div>
      <div class="enc-content">
        <section class="enc-io" hidden><div class="enc-actions"><strong></strong><button class="button" data-action="import">Import into draft</button><button class="button" data-action="copy">Copy team</button><button class="button" data-action="io">Close</button></div><textarea aria-label="Team export" spellcheck="false"></textarea><small></small></section>
        <main><nav aria-label="Teams"></nav><div class="enc-chain"></div></main>
      </div>
      <div class="enc-legend">${Object.entries({fit:'Fits', linked:'Linked change', rewind:'Rewind', excluded:'Ruled out', pending:'Unverified'}).map(([k, v]) => '<span><i style="background:' + colors[k] + '"></i>' + v + '</span>').join('')}</div>`;
    const $ = sel => dialog.querySelector(sel);
    const button = name => $('[data-action=' + name + ']');
    const changes = () => diff(teams, model.teams);
    const status = (message, state = '') => {
      $('.enc-status').textContent = message;
      $('.enc-status').dataset.state = state;
    };
    const summary = () => {
      const list = changes();
      $('.enc-review').textContent = (verified ? 'Open turn ' + verified.turn + ' · keep branch ' + b.n : 'Draft · turn not verified') +
        '\n\n' + (list.map(c => c.text).join('\n\n') || 'No changes') + (verified?.message ? '\n\n' + verified.message : '');
      button('apply').disabled = busy || !list.length || !verified;
      button('apply').textContent = verified && list.length ? 'Apply · T' + verified.turn : 'Apply';
      for (const el of dialog.querySelectorAll('nav button')) el.classList.toggle('modified', list.some(c => c.id === el.dataset.id));
    };
    const card = id => $('[data-card="' + id + '"]');
    function evidence(id, stat) {
      const dest = card(id)?.querySelector('.enc-evidence');
      if (!dest) return;
      const lines = statSources(b, side, id, stat);
      const link = edges.get(selected)?.find(l => l.id === id && l.stats.includes(stat));
      const branch = verified?.state === 'fit' ? scans.get(id + stat)?.turns || [] : [];
      const entry = b.panel?.pokemon.find(p => p.id === id);
      const range = entry?.ranges?.[stat];
      const label = 'Replay · ' + labels[stat] + (range ? ' ' + range.min + '–' + range.max : '') + (b.inference && !b.inference.complete ? ' · incomplete' : '');
      dest.innerHTML = '<strong>' + esc(label) + '</strong>' + (lines.length ? lines.map(l => '<div>' + esc(l) + '</div>').join('') :
        '<div>No recorded narrowing for this stat.</div>') +
        (proposal && link ? '<div><strong>Linked draft</strong> · the current spread fails with ' + esc(get(teams, selected).species) +
          '. ' + link.evidence.map(e => 'Turn ' + e.turn + ' · ' + esc(e.what.replace(/\bbrn\b/gi, 'burn'))).join(' · ') + '</div>' : '') +
        branch.map(e => '<div><strong>Branch test · ' + e.value + ' ' + labels[stat] + '</strong> · Turn ' + e.turn + ' · ' + esc(e.message) + '</div>').join('') +
        (impact ? '<div><strong>Branch · whole draft</strong> ' + esc(impact) + '</div>' : '');
    }

    function paint(id) {
      const node = card(id);
      const set = get(teams, id);
      node.querySelector('.enc-head b').textContent = remaining(set) + ' SP left';
      const nature = model.natures.find(n => n.name === set.nature);
      for (const row of node.querySelectorAll('.enc-row')) {
        const stat = row.dataset.stat;
        const value = set.evs[stat];
        const slider = row.querySelector('[type=range]');
        const num = row.querySelector('[type=number]');
        slider.value = num.value = value;
        num.max = Math.min(32, value + remaining(set));
        const values = [...(scans.get(id + stat)?.states || [])];
        const entry = b.panel?.pokemon.find(p => p.id === id);
        if (useBounds && entry?.values) {
          for (let i = 0; i < SPAN; i++) if (!entry.values[stat].includes(i)) values[i] = 'excluded';
        }
        if (verified?.state === 'fit') values[value] = 'fit';
        if (verified?.causes?.includes(id + stat)) values[value] = 'rewind';
        if (proposal && selected === id && locks[id]?.length === 1 && locks[id][0] === stat) values[value] = 'linked';
        slider.style.setProperty('--track', track(values));
        slider.dataset.state = values[value] || 'pending';
        slider.style.setProperty('--thumb', values[value] ? colors[values[value]] : 'linear-gradient(white,#c8d6e5)');
        slider.setAttribute('aria-valuetext', value + ' · ' + slider.dataset.state);
        row.querySelector('output').textContent = get(model.tables, id)[set.nature]?.[stat][value] ?? '?';
        const label = row.querySelector('strong');
        label.textContent = labels[stat] + (nature?.plus === stat ? '+' : nature?.minus === stat ? '−' : '');
        label.style.color = nature?.plus === stat ? '#a33631' : nature?.minus === stat ? '#255eab' : '';
      }
    }

    function makeCard(id, highlighted = []) {
      const set = get(teams, id);
      const original = b.evidence?.[+id[1] - 1]?.split('\n\n')[+id.slice(3)];
      const boxes = get(b.inference?.source?.sets || model.teams, id)?.boxes;
      const field = (key, label, value) => '<label>' + label + '<input data-field="' + key + '" value="' + esc(value) + '" spellcheck="false"></label>';
      const node = document.createElement('article');
      node.dataset.card = id;
      node.innerHTML = `
        <div class="enc-head"><i></i><strong>${esc(set.species)}</strong><small>${id.slice(0, 2).toUpperCase()} · IVs 31</small><b></b></div>
        <div class="enc-pair">
          ${field('item', boxes?.item === 'assumed' ? 'Item · guess' : 'Item', set.item)}${field('ability', boxes?.ability === 'assumed' ? 'Ability · guess' : 'Ability', set.ability)}
        </div>
        ${boxes ? '<small>Closed sheet · check guesses against the original set below.</small>' : ''}
        <details class="enc-moves"  ${set.moves.length > 4 ? 'open' : ''}><summary>Moves · ${set.moves.length}</summary>
          <div class="enc-pair">${Array.from({ length: Math.max(4, set.moves.length) }, (_, i) => field('move' + i, 'Move ' + (i + 1), set.moves[i])).join('')}</div>
        </details>
        <div class="enc-pair"><label>Nature<select data-field="nature">${model.natures.map(n =>
          '<option ' + (n.name === set.nature ? 'selected' : '') + ' value="' + esc(n.name) + '">' + esc(n.name) +
          (n.plus ? ' (+' + labels[n.plus] + ', −' + labels[n.minus] + ')' : '') + '</option>').join('')}</select></label>
          <small>Stat Points · 0–32<br>Reduce before increasing</small></div>
        ${STATS.map(stat => `<div class="enc-row ${highlighted.includes(stat) ? 'related' : ''}" data-stat="${stat}">
          <strong></strong><input type="number" min="0" step="1" aria-label="${labels[stat]} points">
          <input type="range" min="0" max="32" step="1" name="evslider-${stat}" aria-label="${labels[stat]} slider">
          <output aria-label="${labels[stat]} stat"></output></div>`).join('')}
        <div class="enc-evidence"></div>
        ${original ? '<details><summary>Original set &amp; ranges</summary><pre>' + esc(original) + '</pre></details>' : ''}`;
      node.querySelector('i').style.cssText = window.Dex?.getPokemonIcon?.(set.species) || '';
      return node;
    }
    function render() {
      const nav = $('nav');
      nav.replaceChildren();
      teams.forEach((team, s) => {
        const name = document.createElement('strong');
        name.textContent = 'P' + (s + 1) + ' · ' + b.players[s];
        nav.append(name);
        team.forEach((set, i) => {
          const id = 'p' + (s + 1) + ':' + i;
          const el = document.createElement('button');
          el.dataset.id = id;
          el.setAttribute('aria-pressed', id === primary);
          const icon = document.createElement('i');
          icon.style.cssText = window.Dex?.getPokemonIcon?.(set.species) || '';
          el.append(icon, set.species);
          nav.append(el);
        });
      });
      const chain = $('.enc-chain');
      chain.replaceChildren();
      let column = [{ id: primary }];
      const seen = new Set();
      let width = 210;
      while (column.length) {
        const col = document.createElement('div');
        col.className = 'enc-column';
        const next = [];
        for (const { id, stats } of column) {
          if (seen.has(id)) {
            for (const stat of stats || []) card(id)?.querySelector('[data-stat=' + stat + ']')?.classList.add('related');
            continue;
          }
          seen.add(id);
          col.append(makeCard(id, stats));
          next.push(...(edges.get(id) || []));
        }
        if (!col.childElementCount) break;
        chain.append(col);
        width += 462;
        column = next;
      }
      dialog.style.width = width + 'px';
      for (const id of seen) {
        paint(id);
        const stat = id === selected ? lastStat : card(id).querySelector('.related')?.dataset.stat || 'hp';
        card(id).dataset.last = stat;
        evidence(id, stat);
      }
      summary();
      if (dialog.open && matchMedia('(max-width:670px)').matches) {
        $('nav [aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'center' });
      }
    }
    function cancelJobs() {
      version++;
      clearTimeout(timer);
      clearTimeout(scanTimer);
      if (running) { worker?.stop(); worker = null; running = false; }
      verified = proposal = impact = null;
      useBounds = false;
      scans.clear();
    }
    const run = (...args) => (worker ||= analyst()).run(...args);
    function report(result) {
      useBounds = result.originalBounds;
      verified = ['fit', 'rewind'].includes(result.state) ? result : null;
      impact = result.state === 'rewind' ? 'Turn ' + result.turn + ' · ' + result.message :
        result.hp ? 'Turn ' + result.hp.turn + ' · ' + result.hp.expected + ' → ' + result.hp.actual : null;
      const changedSheet = b.inference?.complete && !useBounds;
      status(result.state === 'fit' ? (changedSheet ? 'Changed team · original ranges set aside. ' : '') +
        'Verified through turn ' + result.turn + (impact ? ' · HP changes carry forward.' : ' · Original branch kept.') :
        result.state === 'rewind' ? 'Return to turn ' + result.turn + ' · ' + result.message : result.message, result.state);
      summary();
      for (const node of dialog.querySelectorAll('article')) {
        if (verified) for (const row of node.querySelectorAll('.related')) row.classList.remove('related');
        paint(node.dataset.card);
        evidence(node.dataset.card, node.dataset.last || 'hp');
      }
    }
    async function check(v, auto) {
      running = true;
      const id = selected;
      try {
        let result;
        if (!auto) {
          result = await run('draftCheck', context, teams);
          if (v !== version) return;
          report(result);
          if (verified || result.state === 'excluded' || !b.inference?.complete || !b.inference.source || !locks[id]?.length) return;
          status('Replay unverified · checking linked spreads…');
        }
        const found = await run('draftSuggest', context, teams, id, locks, auto);
        if (v !== version) return;
        if (!found.proposal) {
          if (auto) status('No verified completion found with these manual points. Your draft is unchanged.');
          else report(result);
          return;
        }
        if (auto) {
          teams = found.proposal.teams;
          edges.clear();
          render();
          report(found.proposal.result);
          status('Proposed changes · review Apply for all changes and turn ' + verified.turn + '. ' + (verified.message || ''), verified.state);
        } else {
          proposal = found.proposal;
          edges.set(id, found.links);
          render();
          card(found.links[0].id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          status('Linked change needed · edit the highlighted combinations or use Autocomplete to review a verified draft.', 'linked');
        }
      } catch (err) {
        if (v === version) status(formatError(err), 'error');
      } finally { if (v === version) running = false; }
    }
    function changed(id, stat) {
      selected = id;
      cancelJobs();
      const modified = changes();
      if (stat) {
        lastStat = stat;
        const set = get(teams, id), old = get(model.teams, id);
        locks[id] = [...new Set([...(locks[id] || []), stat])].filter(s => set.evs[s] !== old.evs[s]);
      }
      if (!modified.length || primary === id) edges.clear();
      else edges.delete(id);
      // Keep the active slider connected while the pointer is captured.
      const here = card(id);
      if (here) {
        let col = here.parentElement.nextElementSibling;
        while (col) { const next = col.nextElementSibling; col.remove(); col = next; }
        if (!modified.length && primary !== id) render();
        if (primary === id) dialog.style.width = '672px';
      }
      for (const node of dialog.querySelectorAll('article')) {
        paint(node.dataset.card);
        evidence(node.dataset.card, node.dataset.last || 'hp');
      }
      summary();
      status(modified.length ? 'Checking replay and played turns…' : 'No changes · turn ' + turn);
      timer = setTimeout(() => check(version, false), 360);
    }
    function inspect(row) {
      const article = row.closest('article');
      const id = article.dataset.card, stat = row.dataset.stat;
      article.dataset.last = stat;
      evidence(id, stat);
      clearTimeout(scanTimer);
      const v = version;
      scanTimer = setTimeout(async () => {
        if (running || scans.has(id + stat) || verified?.state !== 'fit') return;
        running = true;
        try {
          const states = await run('draftScan', context, teams, id, stat);
          if (v !== version) return;
          scans.set(id + stat, states);
          if (card(id)) {
            paint(id);
            if (card(id).dataset.last === stat) evidence(id, stat);
          }
        } catch { /* A missing scan is neutral. */ }
        finally { if (v === version) running = false; }
      }, 450);
    }
    for (const type of ['mouseover', 'focusin']) dialog.addEventListener(type, event => {
      const row = event.target.closest('.enc-row');
      if (row && !row.contains(event.relatedTarget)) inspect(row);
    });
    dialog.addEventListener('input', event => {
      const field = event.target;
      const article = field.closest('article');
      if (article) $('.enc-io').hidden = true;
      if (!article || busy) return;
      const id = article.dataset.card, set = get(teams, id);
      const stat = field.closest('.enc-row')?.dataset.stat;
      if (stat) {
        if (field.type === 'number' && field.value === '') {
          cancelJobs(); summary(); status('Enter a whole number or leave the field to restore its value.'); return;
        }
        const value = Math.max(0, Math.min(32, set.evs[stat] + remaining(set), Math.floor(Number(field.value))));
        if (set.evs[stat] === value) {
          field.value = value;
          if (!verified && !running && field.type === 'number') changed(id);
          return;
        }
        set.evs[stat] = value;
      } else {
        const key = field.dataset.field;
        if (key.startsWith('move')) {
          set.moves = [...article.querySelectorAll('[data-field^=move]')].map(el => el.value.trim()).filter(Boolean);
          article.querySelector('.enc-moves summary').textContent = 'Moves · ' + set.moves.length;
        } else set[key] = field.value.trim();
      }
      changed(id, stat);
    });
    dialog.addEventListener('focusout', event => {
      if (event.target.type === 'number' && !event.target.value) changed(event.target.closest('article').dataset.card);
    });
    dialog.addEventListener('click', async event => {
      const el = event.target.closest('button');
      if (!el || busy) return;
      const action = el.dataset.action;
      const io = $('.enc-io');
      try {
        if (el.dataset.id) {
          lastStat = 'hp';
          primary = selected = el.dataset.id;
          io.hidden = true;
          edges.clear();
          render();
          changed(primary);
        } else if (action === 'cancel') dialog.close();
        else if (action === 'reset') {
          lastStat = 'hp';
          teams = structuredClone(model.teams);
          for (const k in locks) delete locks[k];
          edges.clear();
          io.hidden = true;
          render(); changed(primary);
        } else if (action === 'auto') {
          io.hidden = true;
          const found = proposal;
          cancelJobs(); summary();
          const previous = version;
          if (found) {
            teams = found.teams;
            edges.clear(); render(); report(found.result);
            status('Verified completion · hover or focus Apply to review every change.', 'fit');
          } else {
            status('Checking common competitive spreads against the replay…');
            await check(version, true);
            if (version === previous && !verified && !running && $('.enc-status').textContent.startsWith('No verified')) {
              const message = $('.enc-status').textContent;
              await check(version, false);
              if (version === previous && verified) status(message);
            }
          }
        } else if (action === 'io') {
          io.hidden = !io.hidden;
          if (!io.hidden) {
            cancelJobs();
            summary();
            status('Review the team text, then import it into the draft or close to discard the text.');
            io.querySelector('strong').textContent = b.players[+primary[1] - 1];
            io.querySelector('textarea').value = await call('draftExport', teams[+primary[1] - 1]);
            io.querySelector('small').textContent = 'Showdown export · use exact Stat Points. Import replaces this side of the draft.';
            io.querySelector('textarea').select();
          } else changed(primary);
        } else if (action === 'copy') {
          await navigator.clipboard.writeText(io.querySelector('textarea').value);
          io.querySelector('small').textContent = 'Copied.';
        } else if (action === 'import') {
          const startedAt = version;
          const i = +primary[1] - 1;
          const team = await call('draftImport', io.querySelector('textarea').value, model.teams[i], primary.slice(0, 2));
          if (startedAt !== version) return;
          teams[i] = team;
          team.forEach((set, j) => { locks[primary.slice(0, 3) + j] = STATS.slice(); });
          io.hidden = true; edges.clear(); render(); changed(primary);
        } else if (action === 'apply' && verified) {
          busy = true;
          $('.enc-content').inert = true;
          summary();
          status('Opening a new branch at turn ' + verified.turn + '…');
          await apply(b, token, verified, side);
          dialog.close();
        }
      } catch (err) {
        busy = false; $('.enc-content').inert = false; summary();
        status(formatError(err), 'error');
      }
    });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.onclose = () => {
      cancelJobs(); worker?.stop(); dialog.remove(); active = null;
    };
    document.body.append(dialog);
    render();
    dialog.showModal();
    button('cancel').focus();
    status('Checking the selected teams · turn ' + turn);
    check(version, false);
  }
  return { attach, open };
}
