/**
 * The Stat Point panel of a branch, in the live client: what the replay
 * allows each Pokemon's Stat Points to be, in every Pokemon's tooltip, a block
 * just before turn 1 of the battle log with the same for every inferred
 * Pokemon, and, at the end of each turn the log shows, what that turn proved.
 * Hovering a range in the block says which turns narrowed it; clicking keeps
 * that open. Each room says the Pokemon as its own side sees them: "your" for
 * its own team, "the opposing" for the other, so a mirror stays readable.
 *
 * The tooltip shows each stat's range as a bar over 0 to the most one stat
 * takes, the stat values
 * at its ends, and a tick where the battle's own spread sits: the branch runs
 * on the spread its rebuild found, and nothing in the tooltip changes it.
 * The team editor verifies draft combinations in a separate worker.
 *
 * Where the replay narrowed which HP goes with which Defence or Special
 * Defence, the sources of those ranges end with the pairings left, as grids.
 *
 * A game of a best-of set opens combined with the set's other games the
 * recordings store holds (`combineGames` in `infer.mjs`): every game is one
 * team, so the ranges and the counts are what all of them leave, the block
 * and the tooltip say which games those are, and a range's sources are every
 * game's events, each under its game. A turn's lines in the log are this
 * game's own.
 *
 * The tooltip is the one `rng-panel.js` keeps up while the pointer is in it;
 * the section's `keeps-open` class asks for that.
 */

const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const LABEL = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };
const SPAN = 33;

const toId = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const count = n => Number(n).toLocaleString('en');
const short = n => (n >= 1e12 ? `${(n / 1e12).toFixed(1)}T` : n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : count(n));
const range = r => (r ? (r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`) : 'none');

// ---------------------------------------------------------------- the log

const unpackBits = (text, length) => {
  const raw = atob(text);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (raw.charCodeAt(i >> 3) >> (i & 7)) & 1;
  return out;
};

const FULL = { min: 0, max: SPAN - 1 };
const fullRange = training => training?.evs ? { min: 0, max: training.cap } : FULL;
const initialText = (stat, r) => `initial ${LABEL[stat]} ${range(r)}${r.count < r.max - r.min + 1 ? ` (${r.count} values)` : ''}`;

/** A Pokemon as one room says it: the room's own side's is "your", the other's "the opposing". */
const whose = (id, name, side) => `${id.slice(0, 2) === side ? 'your' : 'the opposing'} ${name}`;

/** What the Stat Points shown are read from: the replay, or the games of its best-of set combined with it. */
function readFrom(inf) {
  const games = inf?.combined?.games || [];
  return games.length > 1 ? `games ${games.slice(0, -1).join(', ')} and ${games[games.length - 1]} of this set` : 'the replay';
}

/** Where an event or check was seen: its turn, and its game when games were combined. */
const seenAt = e => (e.game ? `Game ${e.game}, turn ${e.turn ?? 0}` : `Turn ${e.turn ?? 0}`);

/**
 * A description as one room reads it, each Pokemon it names said as that
 * room's own or the opposing one. One from before names were marked reads as
 * it was written.
 */
function described(e, side) {
  let text = String(e.what);
  for (const w of [...(e.who || [])].sort((x, y) => y.at - x.at)) {
    text = `${text.slice(0, w.at)}${w.id.slice(0, 2) === side ? 'your ' : 'the opposing '}${text.slice(w.at)}`;
  }
  text = text.replace(/\bbrn\b/gi, 'burn');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Where each inferred Pokemon's ranges came from: per stat, every event that
 * moved its range, and under HP, Defence and Special Defence every event that
 * moved which of them go together. Events run in the order the log shows the
 * turns, each new range kept inside the last: the evidence pass reads speed
 * order after every hit, so its own order is not the battle's. Combined games
 * run one after another, in the set's order.
 */
function sourcesOf(inf) {
  const out = new Map();
  const at = (id) => {
    if (!out.has(id)) {
      out.set(id, {
        ranges: Object.fromEntries(STATS.map(s => [s, fullRange(inf.training)])),
        grids: null,
        steps: Object.fromEntries(STATS.map(s => [s, []])),
        all: [],
      });
    }
    return out.get(id);
  };
  const events = (inf.events || []).map((e, order) => ({ ...e, order }))
    .sort((x, y) => (x.game || 0) - (y.game || 0) || x.turn - y.turn || x.order - y.order);
  for (const e of events) {
    for (const c of e.cuts) {
      const now = at(c.id);
      const moved = {};
      for (const s of c.narrowed) {
        const was = now.ranges[s];
        const to = c.stats[s];
        const next = was && to ? { min: Math.max(was.min, to.min), max: Math.min(was.max, to.max) } : null;
        const kept = next && next.min <= next.max ? next : null;
        if (range(kept) === range(was)) continue;
        moved[s] = { from: was, to: kept };
        now.ranges[s] = kept;
      }
      const changedPairs = [];
      if (c.grids) {
        const after = {};
        for (const d of ['def', 'spd']) {
          after[d] = unpackBits(c.grids[d], SPAN * SPAN);
          if (now.grids) after[d] = after[d].map((v, i) => v & now.grids[d][i]);
          if (!now.grids ? after[d].includes(0) : after[d].some((v, i) => v !== now.grids[d][i])) changedPairs.push(d);
        }
        now.grids = after;
      }
      const paired = changedPairs.length > 0;
      const initial = c.initialStats || {};
      const step = { e, moved, paired, changedPairs, initial };
      now.all.push(step);
      for (const s of Object.keys(moved)) now.steps[s].push(step);
      for (const s of STATS) if (initial[s] && !moved[s]) now.steps[s].push(step);
      if (paired) for (const s of ['hp', ...changedPairs]) if (!moved[s] && !initial[s]) now.steps[s].push(step);
    }
  }
  return out;
}

/**
 * What the replay allows - or every game of its set combined with it - as the
 * one block a room's log opens with, just before turn 1: a table per inferred
 * team, the room's own side as "your team". Every cell names its Pokemon and
 * stat in its class, so hovering or clicking it can say where that range came
 * from.
 */
function summaryBlock(b, side) {
  const inf = b.inference;
  const sources = sourcesOf(inf);
  const inferred = (b.panel?.pokemon || []).filter(p => p.inferred);
  const cell = 'white-space:nowrap;padding:0 3px;text-align:right';
  let html = `<div class="infobox sp-summary"><strong>${inf.training?.evs ? 'EVs' : 'Stat Points'} ${readFrom(inf)} allow${inf.combined ? '' : 's'}</strong>`;
  if (inf.training?.evs) html += `<div><small>See Replay evidence in Edit teams for IVs${inf.training.tera ? ', Tera types' : ''} and initial stats. Ranges can include unverified combinations.</small></div>`;
  if (inf.pokemon?.some(p => p.species === null)) {
    html += '<div><small>Unseen slots use guessed species. Replace them in Edit teams.</small></div>';
  }
  for (const own of [false, true]) {
    const team = inferred.filter(p => (p.side === side) === own);
    if (!team.length) continue;
    html += `<div style="margin-top:4px"><small>${own ? 'Your team' : 'The opposing team'}</small></div>` +
      `<table style="font-size:8pt"><tr><th></th>${STATS.map(s => `<th style="${cell}">${LABEL[s]}</th>`).join('')}</tr>`;
    for (const p of team) {
      const key = p.id.replace(':', '-');
      html += `<tr><td class="sp-cell sp-at-${key}-all" style="white-space:nowrap;cursor:help">${escapeHtml(p.name)}</td>`;
      if (p.unrecorded) {
        html += `<td colspan="${STATS.length}"><small>this recording did not keep its ranges</small></td></tr>`;
        continue;
      }
      const src = sources.get(p.id);
      for (const s of STATS) {
        const learned = !!src?.steps[s].length || range(p.ranges[s]) !== range(fullRange(inf.training));
        html += `<td class="sp-cell sp-at-${key}-${s}" style="${cell};cursor:help${learned ? ';font-weight:bold' : ';color:#888'}">` +
          `${range(p.ranges[s])}</td>`;
      }
      html += '</tr>';
    }
    html += '</table>';
  }
  const checks = [...new Set((inf.checks || []).map(c => `${seenAt(c)} · ${described(c, side)} — ${c.reason}`))];
  if (checks.length) {
    html += `<details><summary>${checks.length} observation${checks.length === 1 ? '' : 's'} left out of the ranges</summary>` +
      `${checks.map(c => `<div><small>${escapeHtml(c)}</small></div>`).join('')}</details>`;
  }
  if (inf.complete === false) html += '<div><strong>Partial replay. Only the matching turns are verified.</strong></div>';
  if (inf.pokemon?.every(p => p.spreads === p.from)) html += `<div>No ${inf.training?.evs ? 'EV ' : ''}spreads were ruled out.</div>`;
  html += '<div><small style="color:#888">Hover a range or a name to see where it came from; click to keep it open. ' +
    'Hover a Pok&eacute;mon on the field for its ranges.</small></div></div>';
  return `|raw|${html}`;
}

/**
 * Each event of this game that moved a range or a pairing, by turn, with what
 * it moved for every Pokemon it narrowed. A combined set's other games stay
 * in the block's sources only: their turns are not this log's.
 */
function proofsByTurn(inf) {
  const others = new Set((inf.combined?.with || []).map(g => g.game));
  const byEvent = new Map();
  for (const [id, src] of sourcesOf(inf)) {
    for (const { e, moved, paired, initial } of src.all) {
      if (e.game && others.has(e.game)) continue;
      if (!Object.keys(moved).length && !paired && !Object.keys(initial).length) continue;
      if (!byEvent.has(e.order)) byEvent.set(e.order, { e, cuts: [] });
      byEvent.get(e.order).cuts.push({ id, moved, paired, initial });
    }
  }
  const out = new Map();
  for (const proof of [...byEvent.values()].sort((x, y) => x.e.turn - y.e.turn || x.e.order - y.e.order)) {
    const t = proof.e.turn ?? 0;
    if (!out.has(t)) out.set(t, []);
    out.get(t).push(proof);
  }
  return out;
}

/** One line of the log: an event, and what it moved, as one room says it. */
function proofHtml(b, side, { e, cuts }) {
  const name = id => escapeHtml(whose(id, b.panel.pokemon.find(p => p.id === id)?.name || id, side));
  const said = cuts.map(({ id, moved, paired, initial }) => {
    const parts = Object.entries(moved).map(([s, m]) => `${LABEL[s]} <b>${range(m.to)}</b> <s>${range(m.from)}</s>`);
    for (const s of STATS) if (initial[s]) parts.push(escapeHtml(initialText(s, initial[s])));
    if (paired && !parts.length) parts.push('fewer HP, Def and SpD combinations fit');
    return `${name(id)}: ${parts.join(', ')}`;
  });
  return `|raw|<div class="sp-proof"><small>Proved</small> ${escapeHtml(described(e, side))}` +
    `${e.shown !== undefined ? ` <small>(shown ${escapeHtml(e.shown)})</small>` : ''}<br />&rarr; ${said.join(' &middot; ')}</div>`;
}

/**
 * A room's scrollback with the Stat Point block in it, just before turn 1,
 * and at the end of every turn the lines that turn proved: what was seen
 * before turn 1 goes just after the block.
 */
export function annotate(lines, b, side) {
  if (!b.inference || !b.panel) return lines;
  const proofs = proofsByTurn(b.inference);
  const said = t => (proofs.get(t) || []).map(p => proofHtml(b, side, p));
  const out = [];
  let placed = false;
  for (const line of lines) {
    const turn = /^\|turn\|(\d+)/.exec(line);
    if (turn) {
      const t = Number(turn[1]);
      if (!placed) { out.push(summaryBlock(b, side)); placed = true; }
      if (t <= b.start) out.push(...said(t - 1));
    }
    out.push(line);
  }
  if (!placed) out.push(summaryBlock(b, side));
  return out;
}

// ------------------------------------------------------------ where it came from

const GRID_ON = '#4a5f78';
const GRID_OFF = '#dddddd';

/** The box a range's sources show in: the client's own tooltip, drawn the same. */
function sourceHtml(b, side, id, stat) {
  b.sources ||= sourcesOf(b.inference);
  const entry = b.panel.pokemon.find(p => p.id === id);
  if (!entry) return null;
  const src = b.sources.get(id);
  const name = escapeHtml(whose(id, entry.name, side));
  const from = readFrom(b.inference);
  const title = stat === 'all' ? `${name} <small>${count(entry.spreads)} spreads fit ${from}</small>` : `${name} <small>${LABEL[stat]} ${range(entry.ranges[stat])}</small>`;
  let html = `<h2>${title.charAt(0).toUpperCase() + title.slice(1)}</h2>`;
  const steps = !src ? [] : stat === 'all' ? src.all : src.steps[stat];
  for (const { e, moved, paired, initial } of steps) {
    const said = Object.entries(moved).filter(([s]) => stat === 'all' || s === stat)
      .map(([s, m]) => `${LABEL[s]}${entry.training?.evs ? ' EVs' : ''} ${range(m.from)} → ${range(m.to)}`);
    for (const s of STATS) if (initial[s] && (stat === 'all' || stat === s)) said.push(escapeHtml(initialText(s, initial[s])));
    if (paired && (stat === 'all' || !moved[stat])) said.push('which HP goes with which Def and SpD');
    if (!said.length) said.push('which values go together');
    html += `<p class="tooltip-section"><small>${seenAt(e)}</small> ${escapeHtml(described(e, side))}` +
      `${e.shown !== undefined ? ` <small>(shown ${escapeHtml(e.shown)})</small>` : ''}<br />&rarr; ${said.join(', ')}</p>`;
  }
  const last = src ? src.ranges : null;
  const full = fullRange(entry.training);
  const together = (stat === 'all' ? STATS : [stat])
    .filter(s => range(last ? last[s] : full) !== range(entry.ranges[s]))
    .map(s => `${LABEL[s]} ${range(last ? last[s] : full)} → ${range(entry.ranges[s])}`);
  if (together.length) {
    html += `<p class="tooltip-section"><small>Every observation${b.inference.combined ? ` of ${from}` : ''} read together</small><br />&rarr; ${together.join(', ')}</p>`;
  }
  if (!steps.length && !together.length) {
    html += `<p class="tooltip-section">Nothing in ${from} narrowed this.</p>`;
  }
  if (entry.grids && ['all', 'hp', 'def', 'spd'].includes(stat) && (entry.grids.def.includes(0) || entry.grids.spd.includes(0))) {
    const pairs = stat === 'def' ? ['def'] : stat === 'spd' ? ['spd'] : ['def', 'spd'];
    html += '<p class="tooltip-section"><small>Which HP still goes with which ' +
      `${pairs.map(d => LABEL[d]).join(' and ')} (HP up, ${pairs.map(d => LABEL[d]).join(' / ')} across, 0 at bottom left)</small><br />` +
      pairs.map(d => `<canvas class="sp-grid" data-sp-pair="${d}" width="${SPAN * 3}" height="${SPAN * 3}" style="margin:2px 6px 2px 0;border:1px solid #888"></canvas>`).join('') +
      '</p>';
  }
  return html;
}

function drawGrids(box, entry) {
  for (const canvas of box.querySelectorAll('canvas.sp-grid')) {
    const mask = entry.grids[canvas.dataset.spPair];
    const g = canvas.getContext('2d');
    for (let hp = 0; hp < SPAN; hp++) {
      for (let x = 0; x < SPAN; x++) {
        g.fillStyle = mask[hp * SPAN + x] ? GRID_ON : GRID_OFF;
        g.fillRect(x * 3, (SPAN - 1 - hp) * 3, 3, 3);
      }
    }
  }
}

// ------------------------------------------------------------ the tooltip

/** The panel entry a tooltip's Pokemon is: same side, by name, else by species. */
function entryFor(b, sideid, name, forme) {
  const mine = (b.panel?.pokemon || []).filter(p => p.side === sideid);
  return mine.find(p => toId(p.name) === toId(name)) ||
    mine.find(p => toId(p.species) === toId(forme) || toId(forme).startsWith(toId(p.species))) || null;
}

function statTable(entry, forme) {
  return entry.stats[forme] || entry.stats[entry.species] || Object.values(entry.stats)[0];
}

/** What the tooltip says of one stat: the range the replay leaves, or the one value a known team has. */
function statRange(entry, stat) {
  if (!entry.inferred) return { min: entry.used[stat], max: entry.used[stat] };
  if (entry.unrecorded) return null;
  return entry.ranges[stat] || null;
}

/** `from` is what the spreads are read from: `readFrom` of the branch's inference. */
function sectionHtml(entry, forme, from) {
  const table = statTable(entry, forme);
  const span = (entry.training?.cap ?? SPAN - 1) + 1;
  let head = entry.training?.evs ? '<strong>EVs</strong> ' : '<strong>Stat Points</strong> ';
  if (!entry.inferred) head += '<small>known</small>';
  else if (entry.unrecorded) head += '<small>this recording did not keep its ranges</small>';
  else if (STATS.some(s => !entry.ranges[s])) head += `<small>no spread fits ${from}</small>`;
  else head += `<small title="${count(entry.spreads)} spreads">${short(entry.spreads)} spreads fit ${from}</small>`;
  let html = `<p class="tooltip-section sp-panel${entry.training?.evs ? ' sp-ev' : ''}"><span class="sp-head">${head}</span>`;
  for (const stat of STATS) {
    const r = statRange(entry, stat);
    const used = entry.used[stat];
    const left = r ? (r.min / span) * 100 : 0;
    const width = r ? ((r.max - r.min + 1) / span) * 100 : 0;
    const value = r ? range(r) : '?';
    const real = r && table ? (r.min === r.max ? `${table[stat][r.min]}` : `${table[stat][r.min]}–${table[stat][r.max]}`) : '';
    const full = r && r.min === 0 && r.max === span - 1;
    html += `<span class="sp-row${full ? ' sp-open' : ''}">` +
      `<span class="sp-label">${LABEL[stat]}</span>` +
      `<span class="sp-bar"><span class="sp-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></span>` +
      (entry.inferred && !entry.unrecorded ? `<span class="sp-tick" style="left:${(((used + 0.5) / span) * 100).toFixed(1)}%" title="this battle runs on ${used}"></span>` : '') +
      '</span>' +
      `<span class="sp-value">${value}</span>` +
      `<span class="sp-stat">${real}</span>` +
      '</span>';
  }
  if (entry.inferred && !entry.unrecorded) {
    if (entry.training?.evs) html += '<span class="sp-foot"><small>Stats use this branch’s IVs and nature.</small></span>';
    html += `<span class="sp-foot"><small>This battle runs on ${STATS.map(s => entry.used[s]).join(' / ')}` +
      `${entry.usedFits === false ? ', which the set\'s other games rule out' : ''}</small></span>`;
  }
  return `${html}</p>`;
}

function addStyles() {
  if (document.getElementById('sp-panel-styles')) return;
  const style = document.createElement('style');
  style.id = 'sp-panel-styles';
  style.textContent = [
    '#tooltipwrapper .tooltip p.sp-panel { margin: 0; padding-top: 3px; }',
    '#tooltipwrapper .tooltip .sp-head, #tooltipwrapper .tooltip .sp-foot { display: block; line-height: 20px; font-size: 9pt; white-space: nowrap; }',
    '#tooltipwrapper .tooltip p.sp-panel .sp-foot { white-space: normal; line-height: 15px; padding: 3px 0; overflow-wrap: anywhere; }',
    '#tooltipwrapper .tooltip:has(.sp-panel) { max-height: calc(100dvh - 24px); overflow-y: auto; }',
    '#tooltipwrapper .tooltip .sp-head small, #tooltipwrapper .tooltip .sp-foot small { font-size: 8pt; color: #666666; }',
    '#tooltipwrapper .tooltip .sp-row { display: block; height: 18px; line-height: 18px; white-space: nowrap; font-size: 9pt; }',
    '#tooltipwrapper .tooltip .sp-label { display: inline-block; width: 30px; vertical-align: middle; }',
    '#tooltipwrapper .tooltip .sp-bar { position: relative; display: inline-block; width: 120px; height: 8px; margin: 0 6px 0 2px;',
    '  vertical-align: middle; background: #e2e2e2; border-radius: 4px; }',
    '#tooltipwrapper .tooltip .sp-fill { position: absolute; top: 0; bottom: 0; background: #4a6d9a; border-radius: 4px; }',
    '#tooltipwrapper .tooltip .sp-open .sp-fill { background: #b9c6d6; }',
    '#tooltipwrapper .tooltip .sp-tick { position: absolute; top: -3px; width: 2px; height: 14px; margin-left: -1px; background: #222222; }',
    '#tooltipwrapper .tooltip .sp-value { display: inline-block; width: 40px; font-weight: bold; vertical-align: middle; }',
    // EV ranges can have three digits at both ends.
    '#tooltipwrapper .tooltip .sp-ev .sp-bar { width: 100px; }',
    '#tooltipwrapper .tooltip .sp-ev .sp-value { width: 60px; }',
    '#tooltipwrapper .tooltip .sp-open .sp-value { font-weight: normal; color: #777777; }',
    '#tooltipwrapper .tooltip .sp-stat { display: inline-block; width: 56px; text-align: right; color: #555555; vertical-align: middle; }',
    // What a turn proved, at the end of the turn in the battle log.
    '.battle-log .sp-proof { margin: 3px 8px 3px 10px; padding: 3px 7px; border-left: 3px solid #4a6d9a; background: rgba(74,109,154,.09);',
    '  font-size: 8.5pt; line-height: 1.45; }',
    '.battle-log .sp-proof small { color: #666666; }',
    '.battle-log .sp-proof s { color: #888888; }',
    '.dark .battle-log .sp-proof { border-left-color: #8fb3e0; background: rgba(143,179,224,.12); }',
    '.dark .battle-log .sp-proof small, .dark .battle-log .sp-proof s { color: #aaaaaa; }',
    // The box a range's sources show in: `#tooltipwrapper .tooltip` in battle.css, and its locked look once clicked.
    '#sp-source { position: fixed; z-index: 60; width: 300px; text-align: left; color: black; border: 1px solid #888888;',
    '  background: #EEEEEE; background: rgba(240,240,240,.95); border-radius: 5px; pointer-events: none; }',
    '#sp-source.sp-pinned { border: 2px solid #444444; background: #DEDEDE; pointer-events: auto; }',
    '#sp-source h2 { padding: 2px 4px; margin: 0; border-bottom: 1px solid #888888; font-size: 10pt; color: black; }',
    '#sp-source h2 small { font-weight: normal; }',
    '#sp-source p { padding: 2px 4px; margin: 0; font-size: 9pt; }',
    '#sp-source p small { font-size: 8pt; color: #555555; }',
    '#sp-source p.tooltip-section { border-top: 1px solid #aaaaaa; }',
    '#sp-source h2 + p.tooltip-section { border-top: 0; }',
    '.sp-summary .sp-cell:hover, .sp-summary .sp-cell.sp-chosen { background: rgba(120,140,170,.25); }',
  ].join('\n');
  document.head.appendChild(style);
}

/**
 * Wires the panel into the client.
 *
 * @param branchOf  the branch a room belongs to, with its loaded panel, or null
 */
export function install({ branchOf }) {
  // Where a range in the log's Stat Point block came from: shown while a cell
  // is hovered, and kept, in the client's locked look, once it is clicked.
  let pinned = null;
  const cellOf = node => (node && node.closest ? node.closest('.sp-summary .sp-cell') : null);
  const sourceBox = () => {
    let box = document.getElementById('sp-source');
    if (!box) {
      box = document.createElement('div');
      box.id = 'sp-source';
      box.style.display = 'none';
      document.body.appendChild(box);
    }
    return box;
  };
  function hideSource() {
    sourceBox().style.display = 'none';
    sourceBox().classList.remove('sp-pinned');
    if (pinned) pinned.classList.remove('sp-chosen');
    pinned = null;
  }
  function showSource(cell, pin) {
    const m = /\bsp-at-(p[12])-(\d+)-(\w+)\b/.exec(cell.className);
    const room = m && window.app && Object.values(app.rooms).find(r => r && r.el && r.el.contains && r.el.contains(cell));
    const b = room && branchOf(room.id);
    const side = room && /-(p[12])$/.exec(room.id)?.[1];
    if (!b || !b.panel || !side) return;
    const id = `${m[1]}:${m[2]}`;
    const html = sourceHtml(b, side, id, m[3]);
    if (!html) return;
    const box = sourceBox();
    box.innerHTML = html;
    box.classList.toggle('sp-pinned', !!pin);
    box.style.display = 'block';
    drawGrids(box, b.panel.pokemon.find(p => p.id === id));
    const at = cell.getBoundingClientRect();
    const width = box.offsetWidth;
    const left = at.right + 8 + width <= window.innerWidth ? at.right + 8 : Math.max(4, at.left - 8 - width);
    box.style.left = `${left}px`;
    box.style.top = `${Math.max(4, Math.min(at.top, window.innerHeight - box.offsetHeight - 4))}px`;
    if (pin) {
      if (pinned) pinned.classList.remove('sp-chosen');
      pinned = cell;
      cell.classList.add('sp-chosen');
    }
  }
  document.addEventListener('mouseover', (e) => {
    const cell = cellOf(e.target);
    if (cell && !pinned) showSource(cell, false);
  }, true);
  document.addEventListener('mouseout', (e) => {
    const cell = cellOf(e.target);
    if (cell && !pinned && !(e.relatedTarget && cell.contains(e.relatedTarget))) hideSource();
  }, true);
  document.addEventListener('click', (e) => {
    const cell = cellOf(e.target);
    if (cell) {
      if (pinned === cell) hideSource();
      else showSource(cell, true);
      return;
    }
    if (pinned && !(e.target.closest && e.target.closest('#sp-source'))) hideSource();
  }, true);

  function wrap() {
    const proto = window.BattleTooltips && BattleTooltips.prototype;
    if (!proto) return false;
    if (proto.__spWrapped) return true;
    proto.__spWrapped = true;
    const original = proto.showPokemonTooltip;
    proto.showPokemonTooltip = function (pokemon, serverPokemon, isActive, illusionIndex) {
      const html = original.apply(this, arguments);
      try {
        if (illusionIndex && illusionIndex > 1) return html;
        const roomid = this.battle && this.battle.roomid;
        const b = branchOf(roomid);
        if (!b || !b.panel) return html;
        const side = pokemon && pokemon.side ? pokemon.side : this.battle.mySide;
        const name = pokemon ? pokemon.name : serverPokemon && serverPokemon.name;
        const forme = (pokemon && pokemon.speciesForme) || (serverPokemon && serverPokemon.speciesForme) || '';
        const entry = side && entryFor(b, side.sideid, name, forme);
        if (!entry) return html;
        return html + sectionHtml(entry, forme, readFrom(b.inference));
      } catch (err) {
        return html;
      }
    };
    return true;
  }

  const boot = () => {
    if (!document.head || !wrap()) { setTimeout(boot, 200); return; }
    addStyles();
  };
  boot();
}

/** Loads a branch's panel from its Worker battle, once both rooms can show it. */
export async function loadPanel(b, call) {
  b.panel = await call('spreadPanel', b.key, b.inference || null);
  return b.panel;
}

// Use actual changes to the projected ranges and joint grids. An event that
// merely mentions a Pokémon does not explain a stat.
export function statSources(b, side, id, stat) {
  if (!b.inference) return [];
  b.sources ||= sourcesOf(b.inference);
  return (b.sources.get(id)?.steps[stat] || []).map(({ e, moved, changedPairs, initial }) => {
    const direct = moved[stat];
    const linked = e.cuts.flatMap(c => c.narrowed.filter(s => c.id !== id || stat !== s)
      .map(s => c.pokemon + ' ' + LABEL[s]));
    const detail = direct ? LABEL[stat] + ' ' + range(direct.from) + ' → ' + range(direct.to) :
      initial[stat] ? initialText(stat, initial[stat]) :
      'Fewer HP + ' + changedPairs.map(d => LABEL[d]).join(' / ') + ' combinations';
    return seenAt(e) + ' · ' + described(e, side) + (e.shown ? ' (' + e.shown + ')' : '') +
      ' · ' + detail + (linked.length ? ' · Also narrowed ' + linked.join(', ') : '');
  });
}
