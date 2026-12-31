/** One draft across both teams. No editor control writes to a live battle. */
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
.enc-team-dialog header, .enc-head, .enc-actions { display:flex; align-items:center; flex-wrap:wrap; gap:7px }
.enc-team-dialog header .fa-spinner { visibility:hidden }
.enc-team-dialog[aria-busy=true] header .fa-spinner { visibility:visible }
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
.enc-team-dialog article { width:617px; border:1px solid #adbdcd; border-radius:7px; box-shadow:0 2px 3px #162b470d; background:white; padding:10px 13px }
.enc-head { margin-bottom:8px }
.enc-head strong { font-size:15px }
.enc-team-dialog small { color:#506781; font-size:11px }

.enc-team-dialog .enc-lock { color:#778594; border:0; background:none; padding:0 6px; font-size:14px }
.enc-team-dialog .enc-lock[aria-pressed=true] { color:#174f89 }
.enc-team-dialog .enc-lock[data-blocked] { background:#ffdf91; color:#754700; border-radius:4px }
.enc-team-dialog .enc-lock:hover { color:black }
.enc-team-dialog .statform { width:100%; min-width:0; padding:0; margin:0 }
.enc-team-dialog .statform .enc-locks { width:25px; float:left }
.enc-team-dialog .statform .evslidercol, .enc-team-dialog .statform input.evslider { width:155px }
.enc-team-dialog .statform .statscol { width:42px }
.enc-team-dialog .statform .related { background:#fff1be }
.enc-team-dialog .statform .evslider { background:var(--track) bottom center / 100% 3px no-repeat; cursor:pointer }
.enc-team-dialog .statform .evslider[data-state=linked] { accent-color:#cc9200 }
.enc-team-dialog .statform .evslider[data-state=rewind] { accent-color:#df631e }
.enc-team-dialog .statform * { box-sizing:content-box }
.enc-team-dialog .statform select:disabled { opacity:1; color:#444 }
.enc-field {display:flex;align-items:center;min-width:0}
.enc-team-dialog input[data-field] { min-width:0; width:100%; padding:4px; font-size:13px }
.enc-team-dialog .enc-evidence:empty,.enc-status:empty,.enc-review:empty {display:none}
.enc-team-dialog article:not(:has([data-stat]:is(:hover,:focus-within))) .enc-evidence { display:none }
.enc-team-dialog .enc-evidence {position:absolute;bottom:0;left:0;right:0;background:#fff;z-index:6;padding:10px;box-shadow:0 -1px 5px #0002;pointer-events:none}
.enc-team-dialog .enc-moves input { width:100% }
.enc-team-dialog .enc-moves { grid-template-columns:repeat(4,1fr) }
.enc-team-dialog .enc-pair input:read-only { border-color:transparent;background:none;color:#364552 }
.enc-team-dialog textarea { width:100% }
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
  .enc-team-dialog article { width:calc(100vw - 37px); padding:8px }
  .enc-team-dialog .statform .graphcol,.enc-team-dialog .statform .basestatscol { display:none }
  .enc-team-dialog .statform .evslidercol,.enc-team-dialog .statform .evslider { width:calc(100vw - 245px) }
  .enc-team-dialog header { padding:6px; gap:5px }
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

export function installTeamEditor({ call, analyst, apply, prepare, textEditor }) {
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
    bar.innerHTML = '<button class="button">Edit teams</button><small></small>';
    bar.querySelector('button').onclick = () => open(b, room.id.slice(-2)).catch(err => {
      bar.querySelector('small').textContent = formatError(err);
    });
    (room.el.querySelector('.battle-log') || room.el).prepend(bar);
  }

  async function open(b, side = 'p1') {
    if (active) return;
    await prepare(b);
    if (!b.formatid.includes('champions') || b.panel?.pokemon.some(p => p.training?.evs)) return textEditor.open(b);
    const model = await call('draftModel', b.key);
    if (!window.TeambuilderRoom || !window.BattleStatGuesser) throw new Error('Teambuilder is still loading');
    if (active) return;
    const { token } = model;
    const context = { token, start: b.start, origin: b.origin, inference: b.inference };
    let teams = structuredClone(model.teams);
    let primary = side + ':0';
    let selected = primary;
    let version = 0;
    let linking = false, autoRequested = false;
    let lastStat = 'hp';
    let timer, scanTimer, running, worker, verified, proposal, impact, useBounds, blocked, busy = false;
    const locks = structuredClone(b.locks || {}), edges = new Map(), scans = new Map();
    const dialog = active = document.createElement('dialog');
    dialog.className = 'enc-team-dialog';
    dialog.setAttribute('aria-label', 'Edit teams');
    dialog.innerHTML = `
      <header>
        <span class="enc-apply-wrap" tabindex="0" aria-describedby="enc-review"><button class="button enc-apply" data-action="apply" disabled>Apply changes</button><span class="enc-review" id="enc-review"></span></span>
        <button class="button" data-action="auto">Autocomplete</button>
        <button class="button" data-action="io">Import / export</button>
        <i class="fa fa-spinner fa-spin" aria-hidden="true"></i>
        <span style="flex:1"></span>
        <button class="button" data-action="reset">Reset</button>
        <button class="button" data-action="cancel">Cancel</button>
      </header>
      <div class="enc-status" role="status"></div>
      <div class="enc-content">
        <section class="enc-io" hidden><div class="enc-actions"><strong></strong><button class="button" data-action="import">Import into draft</button><button class="button" data-action="copy">Copy team</button><button class="button" data-action="io">Close</button></div><textarea aria-label="Team export" spellcheck="false"></textarea><small></small></section>
        <main><nav aria-label="Teams"></nav><div class="enc-chain"></div></main>
      </div>
`;
    const $ = sel => dialog.querySelector(sel);
    const button = name => $('[data-action=' + name + ']');
    const changes = () => diff(teams, model.teams);
    const status = (message, state = '') => {
      $('.enc-status').textContent = message;
      $('.enc-status').dataset.state = state;
    };
    const summary = () => {
      const list = changes();
      $('.enc-review').textContent = list.map(c => c.text).join('\n\n') + (impact ? '\n' + impact : '');
      const lockChanged = JSON.stringify(locks) !== JSON.stringify(b.locks || {});
      button('apply').disabled = busy || (!list.length && !lockChanged) || !verified;
      for (const el of dialog.querySelectorAll('nav button')) el.classList.toggle('modified', list.some(c => c.id === el.dataset.id));
    };
    const card = id => $('[data-card="' + id + '"]');
    function evidence(id, stat) {
      const dest = card(id)?.querySelector('.enc-evidence');
      if (!dest) return;
      const lines = statSources(b, side, id, stat);
      const link = edges.get(selected)?.find(l => l.id === id && l.stats.includes(stat));
      const branch = verified?.state === 'fit' ? scans.get(id + stat)?.turns || [] : [];
      dest.innerHTML = lines.map(l => '<div>' + esc(l) + '</div>').join('') +
        (proposal && link ? link.evidence.map(e => '<div>Turn ' + e.turn + ' · ' + esc(e.what) + '</div>').join('') : '') +
        branch.map(e => '<div><strong>Branch test · ' + e.value + ' ' + labels[stat] + '</strong> · Turn ' + e.turn + ' · ' + esc(e.message) + '</div>').join('') +
        (impact ? '<div><strong>Branch · whole draft</strong> ' + esc(impact) + '</div>' : '');
    }

    function paint(id) {
      const node = card(id);
      const set = get(teams, id);
      const builder = node.builder;
      builder.updateStatGraph();
      const nature = model.natures.find(n => n.name === set.nature);
      builder.plus = nature?.plus;
      builder.minus = nature?.minus;
      for (const col of node.querySelectorAll('.statform .col')) {
        STATS.forEach((stat, i) => { if (col.children[i+1]) col.children[i+1].dataset.stat = stat; });
      }
      for (const el of node.querySelectorAll('.enc-lock')) {
        const on = (el.dataset.key === 'all' ? [...STATS, 'nature'] : [el.dataset.key]).every(k => locks[id]?.includes(k));
        el.setAttribute('aria-pressed', on);
        el.innerHTML = '<span class="fa fa-' + (on ? 'lock' : 'unlock-alt') + '"></span>';
      }
      for (const stat of STATS) {
        const value = set.evs[stat];
        const slider = node.querySelector('[name=evslider-' + stat + ']');
        const num = node.querySelector('[name=stat-' + stat + ']');
        slider.value = value;
        num.value = (value || '') + (builder.plus === stat ? '+' : builder.minus === stat ? '-' : '');
        const values = [...(scans.get(id + stat)?.states || [])];
        const entry = b.panel?.pokemon.find(p => p.id === id);
        if (useBounds && entry?.values) {
          for (let i = 0; i < SPAN; i++) if (!entry.values[stat].includes(i)) values[i] = 'excluded';
        }
        if (verified?.state === 'fit') values[value] = 'fit';
        if (verified?.causes?.includes(id + stat)) values[value] = 'rewind';
        if (proposal && selected === id && lastStat === stat) values[value] = 'linked';
        slider.style.setProperty('--track', track(values));
        slider.dataset.state = values[value] || 'pending';
        slider.setAttribute('aria-valuetext', value + ' · ' + slider.dataset.state);
      }
    }

    // Render the live client's form on an isolated set. Nothing calls save()
    // or touches Storage.teams. Use the simulator's numbers for getStat.
    function makeCard(id, highlighted = []) {
      const set = get(teams, id);
      const known = b.teamEvidence?.[+id[1]-1]?.[+id.slice(3)];
      const original = b.evidence?.[+id[1] - 1]?.split('\n\n')[+id.slice(3)];
      const fixed = (key, value) => !!known && (key.startsWith('move') ?
        !!value && known.moves?.some(m => toID(m) === toID(value)) : known[key] != null);
      const field = (key, value, name) => '<span class="enc-field"><input class="textbox" data-field="' + key + '" aria-label="' + name +
        '" placeholder="' + name + '" value="' + esc(value) + '" ' + (fixed(key, value) ? 'readonly' : '') + '>' + (fixed(key,value) ? '' : lock(key)) + '</span>';
      const lock = key => '<button class="enc-lock" data-action="lock" data-key="' + key +
        '" aria-label="Lock ' + (labels[key] || (key === 'all' ? 'spread' : 'nature')) + '"></button>';
      const node = document.createElement('article');
      node.dataset.card = id;
      node.innerHTML = '<div class="enc-head"><i></i><strong>' + esc(set.species) + '</strong>' + lock('all') + '</div>' +
        '<div class="enc-pair">' + field('item',set.item,'Item') + field('ability',set.ability,'Ability') + '</div>' +
        '<div class="enc-pair enc-moves">' + Array.from({length:Math.max(4,set.moves.length)}, (_, i) =>
          field('move'+i,set.moves[i],'Move '+(i+1))).join('') + '</div><div class="enc-chart"></div>' +
        '<div class="enc-evidence"></div>' +
        (original ? '<details><summary>Original</summary><pre>' + esc(original) + '</pre></details>' : '');
      node.querySelector('i').style.cssText = Dex.getPokemonIcon(set.species);
      const chart = window.jQuery(node.querySelector('.enc-chart'));
      const builder = node.builder = Object.assign(Object.create(TeambuilderRoom.prototype), {
        curTeam:{format:model.formatid,gen:9,dex:Dex}, curSet:set, curChartType:'stats', $chart:chart,
        $:selector => chart.find(selector), checkStatOptimizations() {}, smogdexLink:() => '',
        getStat:(k, pokemon = set, value = pokemon.evs[k]) => get(model.tables,id)[pokemon.nature][k][value],
      });
      builder.updateStatForm();
      chart.find('.resultheader,p:not(:has(select))').remove();
      chart.find('.statscol').after('<div class="col enc-locks"><div></div>' +
        STATS.map(k => '<div>' + lock(k) + '</div>').join('') + '</div>');
      const nature = chart.find('select[name=nature]').attr('data-field','nature').prop('disabled',fixed('nature'));
      if (!fixed('nature')) nature.after(lock('nature'));
      for (const stat of STATS) {
        chart.find('[name=evslider-' + stat + ']').attr({'aria-label':labels[stat],tabindex:0}).removeAttr('aria-hidden');
        chart.find('[name=stat-' + stat + ']').attr({'aria-label':labels[stat] + ' points',inputmode:'numeric'});
        if (highlighted.includes(stat)) chart.find('.col > :nth-child('+(STATS.indexOf(stat)+2)+')').addClass('related');
      }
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
        width += 631;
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
    function finishCheck() {
      running = linking = autoRequested = false;
      dialog.removeAttribute('aria-busy');
      button('auto').disabled = false;
    }
    function cancelJobs() {
      version++;
      clearTimeout(timer);
      clearTimeout(scanTimer);
      if (running) { worker?.stop(); worker = null; }
      finishCheck();
      for (const el of dialog.querySelectorAll('[data-blocked]')) {
        delete el.dataset.blocked;
        el.removeAttribute('title');
      }
      blocked = verified = proposal = impact = null;
      useBounds = false;
      scans.clear();
    }
    const run = (...args) => (worker ||= analyst()).run(...args);
    function report(result) {
      useBounds = result.originalBounds;
      verified = ['fit', 'rewind'].includes(result.state) ? result : null;
      impact = result.state === 'rewind' ? 'Turn ' + result.turn + ' · ' + result.message :
        result.hp ? 'Turn ' + result.hp.turn + ' · ' + result.hp.message : null;
      status(result.state === 'fit' ? '' : result.state === 'rewind' ? '↶ Turn ' + result.turn :
        result.state === 'pending' ? 'Unverified' : result.message, result.state);
      summary();
      for (const node of dialog.querySelectorAll('article')) {
        if (verified) for (const row of node.querySelectorAll('.related')) row.classList.remove('related');
        paint(node.dataset.card);
        evidence(node.dataset.card, node.dataset.last || 'hp');
      }
    }
    async function check(v, auto) {
      running = true;
      dialog.setAttribute('aria-busy','true');
      button('auto').disabled = auto;
      const id = selected;
      try {
        let result;
        if (!auto) {
          result = await run('draftCheck', context, teams);
          if (v !== version) return;
          report(result);
          if (verified || result.state === 'excluded' || !b.inference?.complete || !b.inference.source || !locks[id]?.length) return;
          linking = true;
          status('');
        }
        const suggest = (fill, skipLinks) => run('draftSuggest', context, teams, id, locks, fill,
          get(model.tables,id), b.teamEvidence?.[+id[1]-1]?.[+id.slice(3)], skipLinks);
        let found = await suggest(auto, false);
        if (v !== version) return;
        // A click during the pin uses its verified result. If it found
        // nothing, still try this Pokémon alone without repeating the pin.
        if (autoRequested) {
          auto = true;
          if (!found.proposal) found = await suggest(true, true);
          if (v !== version) return;
        }
        if (found.blocked) {
          blocked = found.blocked;
          const el = card(blocked.id)?.querySelector('[data-key="' + blocked.key + '"]');
          if (el) {
            el.dataset.blocked = '';
            const other = get(blocked.proposal.teams,blocked.id);
            const now = get(teams,blocked.id);
            const stat = blocked.key;
            const actual = set => get(model.tables,blocked.id)[set.nature][stat]?.[set.evs[stat]];
            el.title = diff(blocked.proposal.teams,teams).map(c => c.text).join('\n') +
              (STATS.includes(stat) ? '\n' + labels[stat] + ' ' + actual(now) + ' → ' + actual(other) : '');
          }
          status('');
          summary();
          return;
        }
        if (!found.proposal) {
          if (auto) status('No verified spread');
          else report(result);
          return;
        }
        if (auto) {
          teams = found.proposal.teams;
          edges.clear();
          render();
          report(found.proposal.result);

        } else {
          proposal = found.proposal;
          edges.set(id, found.links);
          render();
          card(found.links[0].id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          status('');
        }
      } catch (err) {
        if (v === version) status(formatError(err), 'error');
      } finally { if (v === version) finishCheck(); }
    }
    function changed(id, stat) {
      selected = id;
      cancelJobs();
      const modified = changes();
      if (stat) {
        lastStat = stat;
        locks[id] = [...new Set([...(locks[id] || []), stat])];
      }
      if (!modified.length || primary === id) edges.clear();
      else edges.delete(id);
      // Keep the active slider connected while the pointer is captured.
      const here = card(id);
      if (here) {
        let col = here.parentElement.nextElementSibling;
        while (col) { const next = col.nextElementSibling; col.remove(); col = next; }
        if (!modified.length && primary !== id) render();
        if (primary === id) dialog.style.width = '841px';
      }
      for (const node of dialog.querySelectorAll('article')) {
        paint(node.dataset.card);
        evidence(node.dataset.card, node.dataset.last || 'hp');
      }
      summary();
      status('');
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
      const row = event.target.closest('[data-stat]');
      if (row && !row.contains(event.relatedTarget)) inspect(row);
    });
    dialog.addEventListener('input', event => {
      const field = event.target;
      const article = field.closest('article');
      if (article) $('.enc-io').hidden = true;
      if (!article || busy) return;
      const id = article.dataset.card, set = get(teams, id);
      const stat = field.closest('[data-stat]')?.dataset.stat;
      if (stat) {
        if (field.type === 'range') {
          const old = set.evs[stat];
          article.builder.statSlide({ currentTarget: field });
          if (old === set.evs[stat]) return;
        } else {
          const raw = field.value.replace(/[+-]/g, '').trim();
          if (!raw) { cancelJobs(); summary(); return; }
          if (!/^\d+$/.test(raw)) { paint(id); return; }
          const value = Math.min(32, set.evs[stat] + remaining(set), Number(raw));
          if (set.evs[stat] === value) {
            paint(id);
            if (!verified && !running && !proposal) changed(id);
            return;
          }
          set.evs[stat] = value;
        }
      } else {
        const key = field.dataset.field;
        if (!key || field.readOnly || field.disabled) return;
        locks[id] = [...new Set([...(locks[id] || []),key])];
        if (key.startsWith('move')) {
          set.moves = [...article.querySelectorAll('[data-field^=move]')].map(el => el.value.trim()).filter(Boolean);

        } else set[key] = field.value.trim();
      }
      changed(id, stat);
    });
    dialog.addEventListener('focusout', event => {
      const el = event.target;
      if (el.name?.startsWith('stat-') && !el.value) {
        const id = el.closest('article').dataset.card, stat = el.name.slice(5);
        get(teams,id).evs[stat] = 0;
        changed(id,stat);
      }
    });
    dialog.addEventListener('click', async event => {
      const el = event.target.closest('button');
      if (!el || busy) return;
      const action = el.dataset.action;
      const io = $('.enc-io');
      try {
        if (action === 'lock') {
          const id = el.closest('article').dataset.card;
          const keys = el.dataset.key === 'all' ? [...STATS,'nature'] : [el.dataset.key];
          const target = new Set(locks[id]);
          const on = keys.every(k => target.has(k));
          for (const k of keys) on ? target.delete(k) : target.add(k);
          if (target.size) locks[id] = [...target]; else delete locks[id];
          if (el.hasAttribute('data-blocked') && blocked) {
            const next = blocked.proposal;
            cancelJobs();
            teams = next.teams;
            edges.clear(); render(); report(next.result);
          } else changed(id);
        } else if (el.dataset.id) {
          lastStat = 'hp';
          primary = selected = el.dataset.id;
          io.hidden = true;
          edges.clear();
          render();
          changed(primary);
        } else if (action === 'cancel') dialog.close();
        else if (action === 'reset') {
          lastStat = 'hp';
          teams[+primary[1]-1][+primary.slice(3)] = structuredClone(get(b.originalTeams || model.teams,primary));
          delete locks[primary];
          edges.clear();
          io.hidden = true;
          render(); changed(primary);
        } else if (action === 'auto') {
          io.hidden = true;
          if (linking) {
            autoRequested = true;
            button('auto').disabled = true;
            return;
          }
          const found = proposal;
          const before = verified;
          cancelJobs(); summary();
          const previous = version;
          if (found) {
            teams = found.teams;
            edges.clear(); render(); report(found.result);

          } else {

            await check(version, true);
            if (version === previous && blocked && before) report(before);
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

            io.querySelector('strong').textContent = b.players[+primary[1] - 1];
            io.querySelector('textarea').value = await call('draftExport', teams[+primary[1] - 1]);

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
          for (const [j,set] of team.entries()) {
            const known = b.teamEvidence?.[i]?.[j];
            if (!known) continue;
            const prev = model.teams[i][j];
            if (['nature','item','ability'].some(k => known[k] != null && set[k] !== prev[k]) ||
                known.moves.some(m => !set.moves.some(v => toID(v) === toID(m)))) throw new Error('Revealed set changed');
          }
          teams[i] = team;
          team.forEach((set, j) => { locks[primary.slice(0, 3) + j] = STATS.slice(); });
          io.hidden = true; edges.clear(); render(); changed(primary);
        } else if (action === 'apply' && verified) {
          busy = true;
          $('.enc-content').inert = true;
          summary();

          await apply(b, token, verified, locks, !changes().length);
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
    if (b.inference && !b.inference.complete) {
      const partial = document.createElement('small');
      partial.className = 'enc-limited';
      partial.textContent = 'Verified through turn ' + (b.last || b.start);
      dialog.querySelector('header').append(partial);
    }
    document.body.append(dialog);
    try {
      render();
      dialog.showModal();
    } catch (error) {
      dialog.remove();
      active = null;
      throw error;
    }
    button('cancel').focus();

    check(version, false);
  }
  return { attach, open };
}
