// Reverse the pinned simulator's message vocabulary. The camera gives us
// fragments, often without a source or a quantity. Only Showdown may fill
// those gaps, and a compatible line is still a hypothesis.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { toID } = require('pokemon-showdown');
const sources = [
  require('pokemon-showdown/dist/data/text/default.js').DefaultText,
  require('pokemon-showdown/dist/data/text/moves.js').MovesText,
  require('pokemon-showdown/dist/data/text/items.js').ItemsText,
  require('pokemon-showdown/dist/data/text/abilities.js').AbilitiesText,
];

const families = {
  start: '-start -singleturn -singlemove -sidestart -fieldstart -weather -status -ability -activate -prepare',
  end: '-end -sideend -fieldend -weather -curestatus -endability -enditem',
  upkeep: '-weather -fieldactivate',
  activate: '-activate -ability -item -enditem -start -boost -setboost -sethp',
  block: '-block -activate -immune -fail -ability',
  alreadyStarted: '-fail -immune',
  damage: '-damage',
  heal: '-heal',
  boost: '-boost -setboost',
  unboost: '-unboost',
  boost0: '-fail',
  unboost0: '-fail',
  swapBoost: '-swapboost',
  swapOffensiveBoost: '-swapboost',
  swapDefensiveBoost: '-swapboost',
  copyBoost: '-copyboost',
  clearBoost: '-clearboost -clearnegativeboost',
  invertBoost: '-invertboost',
  clearAllBoost: '-clearallboost',
  superEffective: '-supereffective',
  extremelyEffective: '-supereffective',
  resisted: '-resisted',
  mostlyIneffective: '-resisted',
  crit: '-crit',
  immune: '-immune',
  miss: '-miss',
  fail: '-fail',
  cant: 'cant',
  prepare: '-prepare',
  noTarget: '-notarget',
  ohko: '-ohko',
  hitCount: '-hitcount',
  changeAbility: '-ability',
  abilityActivation: '-ability',
  takeItem: '-enditem -item',
  removeItem: '-enditem',
  eatItem: '-enditem',
  activateItem: '-item -enditem -activate',
  useGem: '-enditem',
  addItem: '-item',
  transformMega: '-mega detailschange',
  mega: '-mega',
  transform: '-transform detailschange -formechange',
  typeChange: '-start',
  typeAdd: '-start',
  drag: 'drag',
  swap: 'swap',
  combine: '-waiting -combine',
  faint: 'faint',
};
const statNames = {
  attack: 'atk',
  defense: 'def',
  spatk: 'spa',
  specialattack: 'spa',
  spdef: 'spd',
  specialdefense: 'spd',
  speed: 'spe',
  accuracy: 'accuracy',
  evasiveness: 'evasion',
  evasion: 'evasion',
};
const clean = s =>
  s
    .toLowerCase()
    .replace(/é/g, 'e')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const index = new Map();
const vocabulary = new Set();
export const templates = [];
function add(effect, field, text) {
  const family = Object.keys(families)
    .filter(k => field.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  if (!family || typeof text !== 'string' || !text.trim() || text.startsWith('#')) return;
  const parts = clean(text).split(/(\{\w+\})/);
  const anchor = parts
    .filter((_, i) => !(i % 2))
    .join(' ')
    .split(' ')
    .sort((a, b) => b.length - a.length)[0];
  if (!anchor || parts.length > 9) return;
  for (const [i, part] of parts.entries())
    if (!(i % 2)) for (const word of part.split(' ')) if (word.length >= 5) vocabulary.add(word);
  // Only pinned literal text enters this expression. Bound both the input
  // and each capture, including drafts loaded from disk.
  const re = new RegExp(
    '^' +
      parts
        .map((p, i) => (i % 2 ? (parts[i + 1] === 's ' && parts[i + 2] === '{stat}' ? '(.{1,70})' : '(.{1,70}?)') : p))
        .join('') +
      '$',
  );
  const fields = parts.filter((_, i) => i % 2).map(p => p.slice(1, -1));
  const kinds = families[family].split(' ');
  // Some ability messages describe the transformation, while the
  // simulator names that ability on its activation line.
  if (family === 'transform' && sources[3][effect]) kinds.push('-activate');
  const rule = { effect, field, text, re, fields, kinds };
  templates.push(rule);
  if (!index.has(anchor)) index.set(anchor, []);
  index.get(anchor).push(rule);
}
for (const table of sources)
  for (const [id, entry] of Object.entries(table)) {
    if (id === 'ui') continue;
    for (const [field, raw] of Object.entries({ ...entry, ...entry.champions })) {
      if (typeof raw !== 'string' || /^(desc|shortDesc|name|weatherName|hitCount)/.test(field)) continue;
      let text = raw;
      if (raw.startsWith('#')) {
        const [alias, other] = raw.slice(1).split('.');
        text = [table, ...sources].map(d => d[alias || id]?.[other || field]).find(Boolean);
      }
      add(id === 'default' ? '' : id, field, text);
    }
  }
// English wording seen on the device. Match the effect named on screen,
// including names that have no separate message in the simulator.
for (const [field, text] of [
  ['changeAbility', "It traced {SOURCE}'s {ABILITY}"],
  ['start', 'A {EFFECT} started blowing on {TEAM}'],
  ['damage', "{POKEMON}'s health was sapped by {EFFECT}"],
  ['damage', '{POKEMON} had its energy drained by {EFFECT}'],
  ['block', "{POKEMON}'s stats were not lowered"],
  ['block', "{POKEMON}'s {STAT} was not lowered"],
  ['hitCount', 'The Pokemon was hit {NUMBER} times'],
  ['hitCount', 'The Pokemon was hit {NUMBER} time'],
  ['damage', '{POKEMON} lost some of its HP'],
  ['heal', '{POKEMON} restored a little HP using its {ITEM}'],
])
  add('', field, text);

// Some encoders turn the last stroke of a letter into another
// letter. Retry one literal word only, never a captured name, move,
// item, stat or number. Keep all compatible readings of a noisy word.
function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + Number(a.length >= b.length)) === b.slice(i + Number(b.length >= a.length));
}
function parse(rule, match, subject, find) {
  const result = { kinds: rule.kinds };
  if (rule.effect) result.effect = rule.effect;
  let actors = [{}],
    stats = [{}];
  for (const [i, key] of rule.fields.entries()) {
    const raw = match[i + 1];
    if (['pokemon', 'source', 'target'].includes(key)) {
      const names = raw.split(/ and | or /).map(s => subject(s));
      // Shared prefixes in e.g. "the opposing X or Y".
      if (names[0].side === 1 && names.length > 1) for (const n of names) n.side = 1;
      if (names.some(n => !n.species)) return [];
      if (key === 'pokemon') actors = names;
      else result[key] = names[0];
    } else if (key === 'team') {
      if (/opposing|foe|opponent/.test(raw)) result.side = 1;
      else if (/your|ally/.test(raw)) result.side = 0;
    } else if (key === 'stat') {
      const names =
        raw
          .replace(/\b5p /g, 'sp ')
          .replace(/\bsp det\b/g, 'sp def')
          .replace(/ and /g, ' ')
          .match(/(?:special|sp) (?:attack|defense|atk|def)|\w+/g) || [];
      stats = names.map(s => ({ stat: statNames[toID(s)] }));
      if (!stats.length || stats.some(s => !s.stat)) return [];
      const stage = /^unboost|^boost/.test(rule.field);
      if (stage) result.stages = Number(/boost(\d)/.exec(rule.field)?.[1] || 1);
    } else if (key === 'number') {
      if (!/^\d{1,2}$/.test(raw)) return [];
      if (rule.kinds.includes('-hitcount')) result.hits = Number(raw);
      else result.counter = Number(raw);
    } else if (['item', 'move', 'ability', 'effect'].includes(key)) {
      const value = key === 'effect' ? toID(raw) : find(key === 'ability' ? 'abilities' : key + 's', raw);
      if (!value) return [];
      result[key] = value;
    }
  }
  return actors.flatMap(a => stats.map(s => ({ ...result, ...a, ...s })));
}

export function readMessage(text, subject, find) {
  if (text.length > 200) return [];
  const normalized = clean(text)
    .replace(/\b(fell|rose|itself|fainted)[li]$/, '$1')
    .replace(/\bprotected itse[flit]{2,5}$/, 'protected itself');
  const groups = new Map();
  function collect(line, changed) {
    for (const word of new Set(line.split(' ')))
      for (const rule of index.get(word) || []) {
        const match = rule.re.exec(line);
        if (!match || (changed && match.slice(1).some(value => value.includes(changed)))) continue;
        for (const fact of parse(rule, match, subject, find)) {
          const key = [fact.side, fact.species, fact.stat].join();
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(fact);
        }
      }
  }
  collect(normalized);
  if (!groups.size && !normalized.includes(' used ')) {
    const words = normalized.split(' ');
    for (const [i, word] of words.entries()) {
      if (word.length < 5 || vocabulary.has(word)) continue;
      for (const possible of vocabulary)
        if (oneEdit(word, possible)) collect(words.with(i, possible).join(' '), possible);
    }
  }
  return [...groups.values()];
}

export function observe(list, e, turn, groups) {
  for (const alternatives of groups) {
    const signature = JSON.stringify(alternatives);
    let prev;
    for (let i = list.length - 1; i >= 0; i--) {
      const x = list[i];
      if (e.time - x.time >= (e.kind === 'effect' ? 5 : 2.5)) break;
      if (x.turn === turn && x.channel === e.kind && JSON.stringify(x.alternatives) === signature) {
        prev = x;
        break;
      }
    }
    if (prev) {
      prev.until = e.time;
      if (e.confidence > prev.confidence) {
        prev.text = e.text;
        prev.confidence = e.confidence;
      }
      continue;
    }
    list.push({ time: e.time, turn, text: e.text, channel: e.kind, confidence: e.confidence, alternatives });
  }
}

// Index the same public (or player) channel used by the replay reader.
// Match names as whole fields, never substrings of another item or move.
function indexLog(log) {
  let turn = 0,
    weather,
    move;
  const byTurn = new Map();
  for (const [index, line] of log.entries()) {
    const fields = line.split('|');
    const [, kind, who, value, extra] = fields;
    if (kind === 'move') move = toID(value);
    if (kind === 'turn') {
      turn = +who;
      move = undefined;
      continue;
    }
    if (!kind?.startsWith('-') && !['cant', 'faint', 'drag', 'swap', 'detailschange'].includes(kind)) continue;
    const tokens = new Set(
      fields.slice(2).map(s => toID(s.replace(/^\[\w+\]\s*/, '').replace(/^(?:move|item|ability): /, ''))),
    );
    if (kind === '-weather' && !line.includes('[upkeep]')) {
      if (who === 'none') tokens.add(weather);
      weather = toID(who);
    }
    if (!byTurn.has(turn)) byTurn.set(turn, []);
    byTurn.get(turn).push({ index, kind, who, value, extra, tokens, line, move });
  }
  return byTurn;
}
function agrees(a, l) {
  if (!a.popup && !a.kinds.includes(l.kind)) return false;
  const owner =
    (a.popup && l.kind !== '-ability') || (!a.popup && l.kind === '-heal' && a.source)
      ? /\[of\] (p[12][ab]: [^|]+)/.exec(l.line)?.[1] || l.who
      : l.kind === '-miss'
        ? l.value
        : l.who;
  if (
    a.source &&
    !a.species &&
    l.kind === '-heal' &&
    (!owner?.startsWith('p' + (a.source.side + 1)) || toID(owner.slice(5)) !== toID(a.source.species))
  )
    return false;
  if (a.species && (!owner?.startsWith('p' + (a.side + 1)) || toID(owner.slice(5)) !== toID(a.species))) return false;
  if (!a.species && a.side != null && !owner?.startsWith('p' + (a.side + 1))) return false;
  if (
    a.source &&
    l.line.includes('[of]') &&
    !l.tokens.has('p' + (a.source.side + 1) + 'a' + toID(a.source.species)) &&
    !l.tokens.has('p' + (a.source.side + 1) + 'b' + toID(a.source.species))
  )
    return false;
  // Numbered volatile identifiers may abbreviate the effect name and
  // encode the counter in the same field. Require both parts to agree.
  if (a.counter !== undefined) {
    const m = /^([a-z]{4,})([0-9]+)$/.exec(l.value);
    return l.kind === '-start' && !!m && !!a.effect?.startsWith(m[1]) && Number(m[2]) === a.counter;
  }
  for (const k of ['effect', 'item', 'move', 'ability']) if (a[k] && !l.tokens.has(toID(a[k]))) return false;
  return (
    (!a.stat || a.stat === l.value) &&
    (!a.stages || a.stages === Number(l.extra)) &&
    (!a.hits || a.hits === Number(l.value))
  );
}

export function alignEffects(log, effects) {
  const byTurn = indexLog(log);
  const used = new Set();
  return effects.map(e => {
    const candidates = byTurn.get(e.turn) || [];
    const channel = e.channel + (e.alternatives[0].ability || e.alternatives[0].item || '');
    const matched = candidates.find(
      l => !used.has(channel + l.index) && (!e.after || l.move === e.after) && e.alternatives.some(a => agrees(a, l)),
    );
    if (matched) used.add(channel + matched.index);
    return matched?.index ?? null;
  });
}

// A HUD may settle between two moves in one turn. Use the end of a
// visible animation, before the next banner or decision screen. Never
// convert this to a damage amount, or assume which move caused a change.
export function betweenMoves(rows, hp, faints, effects) {
  const checks = [];
  for (const [i, r] of rows.entries()) {
    if (['switch', 'replace'].includes(r.move)) continue;
    const followup = effects.find(
      e => e.time > r.time && e.alternatives.some(a => a.kinds?.some(k => k === '-damage' || k === '-heal')),
    );
    const end = Math.min(rows[i + 1]?.time ?? Infinity, r.time + 12, followup?.time ?? Infinity);
    const groups = new Map();
    for (const h of hp) {
      if (h.time < r.time || h.time >= end || h.opening || h.alternative || h.side === r.side) continue;
      if (!groups.has(h.species)) groups.set(h.species, []);
      groups.get(h.species).push(h);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const last = group.at(-1),
        first = group[0];
      if (last.time - first.time < 0.24 || last.time - r.time < 0.55) continue;
      if (!group.some(h => h.value !== last.value)) continue;
      if (
        faints.some(
          f =>
            f.side === last.side && f.species === last.species && f.turn === r.turn && f.time > r.time && f.time <= end,
        )
      )
        continue;
      // Four unchanged cards during the next menu don't say what the
      // previous move hit. Drop a reading from an interrupted animation.
      if (group.some(h => h.value.includes('/') && h.value.split('/')[1] !== last.value.split('/')[1])) continue;
      checks.push({
        time: last.time,
        turn: r.turn,
        actor: r.species,
        side: last.side,
        species: last.species,
        move: r.move,
        value: last.value,
      });
    }
  }
  return checks;
}

export function endpointErrors(log, checks) {
  const values = new Map();
  let turn = 0,
    actor,
    move,
    side;
  for (const l of log) {
    const [, kind, who, value, extra] = l.split('|');
    if (kind === 'turn') {
      turn = +who;
      move = null;
    }
    if (kind === 'move') {
      actor = who.slice(5);
      move = value;
      side = Number(who[1]) - 1;
    }
    if (!move || kind !== '-damage' || extra?.startsWith('[from]') || side === Number(who[1]) - 1) continue;
    const key = [turn, side, toID(actor), toID(move), toID(who.slice(5))].join();
    values.set(key, value.split(' ')[0]);
  }
  return checks.map(c => {
    const v = values.get([c.turn, 1 - c.side, toID(c.actor), toID(c.move), toID(c.species)].join());
    if (v === undefined) return null;
    return c.value.endsWith('%') ? parseInt(v) + '%' : v;
  });
}
