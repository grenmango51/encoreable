import { betweenMoves, observe, readMessage } from './protocol.mjs';
import prior from '../../../scripts/fixtures/usage-spreads.json' with { type: 'json' };
import { createRequire } from 'module';
import { guessTeam, checkedTeam, hpGuess, trainingFor } from '../../../scripts/lib/replay-teams.mjs';
import { formatGuesses, usualSpreads } from '../../../scripts/lib/inference/usage.mjs';
const { Battle, Teams, TeamValidator, toID } = createRequire(import.meta.url)('pokemon-showdown');

export const formats = [
  'gen9championsvgc2026regmd',
  'gen9championsbssregmd',
  'gen9championsvgc2026regmdbo3',
  'gen9championsvgc2026regmc',
  'gen9championsvgc2026regmbbo3',
];
const stats = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

function distance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]++;
    for (let j = 1; j <= b.length; j++) {
      const was = d[j];
      d[j] = Math.min(was + 1, d[j - 1] + 1, prev + (a[i - 1] !== b[j - 1]));
      prev = was;
    }
  }
  return d.at(-1);
}

export function dictionary(format) {
  if (!formats.includes(format)) throw new Error('Choose a supported Champions format.');
  const validator = TeamValidator.get(format),
    dex = validator.dex;
  const lists = {},
    cache = new Map();
  function find(type, value) {
    const id = toID(value),
      key = type + ':' + id;
    if (!id || id.length > 36) return '';
    if (cache.has(key)) return cache.get(key);
    const exact = dex[type].getByID(id);
    if (exact.exists && !exact.isNonstandard && !exact.battleOnly) return exact.name;
    const list = (lists[type] ??= dex[type].all().filter(x => !x.isNonstandard && !x.battleOnly));
    let best = Math.min(3, Math.floor(id.length * 0.32)),
      name = '';
    for (const x of list) {
      if (Math.abs(id.length - x.id.length) > best) continue;
      const n = distance(id, x.id);
      if (n < best || (!name && n === best)) {
        name = x.name;
        best = n;
        if (!n) break;
      }
    }
    cache.set(key, name);
    return name;
  }
  return { find, dex, validator };
}

function blank(species) {
  return { species, name: species, level: 50, item: '', ability: '', moves: [], nature: '' };
}

export function cardsToTeam(format, cards) {
  const { find, dex } = dictionary(format);
  const moves = cards.find(c => !c.stats),
    points = cards.find(c => c.stats);
  const warnings = [],
    sets = [];
  for (const [i, row] of (moves || points).slots.entries()) {
    const species = find('species', row.species.text);
    if (!species) {
      warnings.push('Check species in slot ' + (i + 1));
      continue;
    }
    if (toID(species) !== toID(row.species.text))
      warnings.push('Check slot ' + (i + 1) + ' • ' + row.species.text + ' → ' + species);
    const set = blank(species);
    set.gender = row.gender;
    const field = (type, source) => {
      const name = find(type, source.text);
      if (!name || toID(name) !== toID(source.text))
        warnings.push(species + ' • ' + type + ' “' + source.text + '” → ' + (name || 'unread'));
      return name;
    };
    if (moves) {
      set.ability = field('abilities', row.ability);
      set.item = field('items', row.item);
      set.moves = row.moves.map(m => field('moves', m)).filter(Boolean);
      const forms = dex.species
        .all()
        .filter(
          s =>
            !s.isNonstandard &&
            !s.battleOnly &&
            s.baseSpecies === dex.species.get(species).baseSpecies &&
            Object.values(s.abilities).includes(set.ability) &&
            (!s.gender || !set.gender || s.gender === set.gender),
        );
      if (forms.length === 1 && forms[0].name !== species) {
        set.name = set.species = forms[0].name;
        warnings.push(species + ' • check form ' + set.species);
      }
    }
    const match = points?.slots.filter(p => find('species', p.species.text) === species);
    if (match?.length === 1) {
      const ps = match[0].points;
      const plus = stats[ps.findIndex(p => p.sign === 1)],
        minus = stats[ps.findIndex(p => p.sign === -1)];
      set.nature = dex.natures.all().find(n => plus && minus && n.plus === plus && n.minus === minus)?.name || '';
      if (!set.nature) warnings.push(species + ' • check nature');
      set.evs = {};
      for (const [j, p] of ps.entries()) {
        const printed = /^\d{1,2}$/.test(p.text) && +p.text <= 32;
        if (!printed || Math.abs(+p.text - p.gauge) > 1)
          warnings.push(species + ' • check ' + stats[j] + ' (' + (p.text || 'unread') + ', gauge ≈ ' + p.gauge + ')');
        set.evs[stats[j]] = printed ? +p.text : p.gauge;
      }
    } else if (points) warnings.push(species + ' • could not match stats');
    sets.push(set);
  }
  return { text: Teams.export(sets), warnings };
}

export function interpret(format, events, layout, teams = ['', '']) {
  const { find, dex } = dictionary(format),
    broadcast = layout === 'broadcast';
  const hints = [new Map(), new Map()],
    active = [[], []],
    order = [[], []],
    warnings = new Set();
  const effects = [],
    unread = [],
    rows = [],
    hp = [],
    fallbackHP = [],
    faints = [],
    critical = [],
    hpWarnings = {},
    shown = [],
    withdrawn = [],
    pendingMega = new Set(),
    targets = [];
  let lastDecision = -Infinity,
    lastAction,
    turn = 1,
    boundary = false,
    lastMove,
    winner,
    forfeit = false;
  function see(side, species, slot) {
    const map = hints[side];
    if (!map.has(species)) map.set(species, blank(species));
    if (slot !== undefined) {
      active[side][slot] = species;
      if (!order[side].includes(species)) order[side].push(species);
    }
    return map.get(species);
  }
  function subject(text) {
    const opposing = /^(?:the )?[aou]pp[oa]sing /i;
    const species = find(
      'species',
      text
        .replace(opposing, '')
        .replace(/ (?:of )?the[s]? .*/i, '')
        .replace(/[’']s$/i, ''),
    );
    const side = opposing.test(text) ? 1 : 0;
    return { species, side };
  }
  // Read a banner as a whole. A less confident threshold can preserve the
  // verb and both names better. Keep competing readings in the raw frames.
  function phrase(e) {
    const readings = [e, ...(Array.isArray(e.alternatives) && !e.original ? e.alternatives.slice(0, 3) : [])];
    let best;
    for (const reading of readings) {
      if (typeof reading?.text !== 'string') continue;
      let text = reading.text
        .trim()
        .replace(/^[GU][ao][!’']\s*/i, 'Go ')
        .split('!')[0]
        .replace(/[.]+$/, '');
      text = text
        .replace(/\b(?:sent ou[lti]|seat out|sot out) /i, 'sent out ')
        .replace(/ (?:wsed|wed|usecl|uscd) /i, ' used ')
        .replace(/([a-z])[lu]sed /i, '$1 used ');
      let score = (reading.confidence || 0) / 100;
      const used = /^(.+?) used (.+)$/i.exec(text);
      if (used) {
        const { species } = subject(used[1]);
        const words = used[2].split(/[^a-zA-Z0-9é'’ -]| [A-Z]{1,2} [A-Z] /)[0].trim();
        let move = find('moves', words);
        if (!move && species && words.length >= 5) {
          // The verb and actor may survive in one threshold and the name
          // of the move in another. Require a unique exact suffix.
          const names = new Set();
          for (const alt of readings) {
            if (typeof alt?.text !== 'string') continue;
            const parts = alt.text.split('!')[0].trim().split(/\s+/);
            for (let n = 1; n <= Math.min(parts.length, 5); n++) {
              const id = toID(parts.slice(-n).join(' '));
              if (id.length < 5 || distance(id, toID(words)) > Math.ceil(id.length / 3)) continue;
              const hit = dex.moves.getByID(id);
              if (hit.exists && !hit.isNonstandard) names.add(hit.name);
            }
          }
          if (names.size === 1) move = [...names][0];
        }
        if (species && move) {
          score += 4 + (toID(words) === toID(move) ? 1 : 0);
          text = used[1] + ' used ' + move;
        }
      } else if (readMessage(text, subject, find).length) score += 3;
      else if (/sent out |^Go |withdrew |come back|fainted|forfeit|^You (?:defeated|[lf]ost to) /i.test(text))
        score += 2;
      if (!best || score > best.score) best = { score, text, reading };
    }
    return best;
  }
  function row(e, side, species, move, target = '') {
    const key = [side, species, move].join();
    if (rows.some(x => x.key === key && e.time - x.time < 3)) return;
    if (lastAction && broadcast && e.time - lastAction.time > 28) boundary = true;
    if (
      boundary ||
      rows.some(x => x.turn === turn && x.side === side && x.species === species && x.move !== 'replace')
    ) {
      if (!boundary) warnings.add('Check turn boundary at ' + e.time + 's');
      turn++;
      boundary = false;
    }
    const action = { key, time: e.time, turn, side, species, move, target };
    rows.push(action);
    lastAction = action;
    return action;
  }
  // A later action can disambiguate a compressed entrance. Only try a
  // unique actor seen on that side, and flag the repair for review.
  const actors = [new Set(), new Set()];
  for (const event of events) {
    if (event.kind !== 'message') continue;
    const m = /^(.+?) used .+/i.exec(event.text);
    if (!m) continue;
    const { side, species } = subject(m[1]);
    if (species) actors[side].add(species);
  }
  for (let i = 0; i < events.length; i++) {
    let e = events[i];
    const next = events[i + 1];
    if (e.kind === 'message' && next?.kind === 'message' && next.time === e.time && e.text && next.text) {
      const combined = e.text.trim() + ' ' + next.text.trim();
      // A second line can also be a completely separate message.
      if (
        !readMessage(e.text, subject, find).length &&
        !readMessage(next.text, subject, find).length &&
        (readMessage(combined, subject, find).length || (/ used$/i.test(e.text.trim()) && find('moves', next.text)))
      ) {
        e = { ...e, text: combined, confidence: Math.min(e.confidence ?? 0, next.confidence ?? 0) };
        i++;
      }
    }
    if (e.original != null && !e.text) continue;
    if (e.kind === 'moves') {
      const species = find('species', e.owner);
      if (species) {
        const choices = e.moves.map(x => find('moves', x.text)).filter(Boolean);
        if (choices.length === 4) see(0, species).menu = choices;
      }
    } else if (e.kind === 'preview') {
      if (shown.length || order[0].length) continue;
      const slots = e.slots.filter(s => find('species', s.species.text));
      if (slots.length < 3) continue;
      for (const s of slots) {
        const species = find('species', s.species.text);
        shown.push(species);
        see(0, species).item = find('items', s.item.text);
      }
    } else if (e.kind === 'decision') {
      lastDecision = e.time;
      if (rows.length) boundary = true;
      lastMove = null;
    } else if (e.kind === 'target') {
      const move = find('moves', e.text);
      if (move) targets.push({ ...e, move });
    } else if (e.kind === 'hp') {
      const species = find('species', e.owner);
      if (!e.text) continue;
      const digits = e.text.replace(/\s/g, '');
      const percent = broadcast || e.side === 1;
      const m = percent ? /^(\d{1,3})%?$/.exec(digits) : /^(\d{1,3})\/?([12]\d\d)$/.exec(digits);
      // A low-resolution stream can preserve the large current value
      // while losing the name or the smaller maximum. Keep it separate
      // from complete readings and never change an occupant with it.
      if (!species || !m) {
        const owner = active[e.side][e.slot];
        if (broadcast || !owner || (species && owner !== species)) continue;
        // The HUD may appear one sample before the menu detector fires.
        const early =
          !percent &&
          events.slice(i + 1, i + 6).some(x => x.kind === 'decision' && x.time >= e.time && x.time - e.time <= 0.5);
        if (!early && e.time - lastDecision > 4) continue;
        const partial = !percent && /^([1-9]\d{0,2})\/\d{0,2}$/.exec(digits);
        if (!m && !partial) continue;
        if (m && (percent ? +m[1] > 100 : +m[1] > +m[2])) continue;
        const value = partial ? partial[1] + '/?' : percent ? +m[1] + '%' : +m[1] + '/' + m[2];
        fallbackHP.push({
          time: e.time,
          side: e.side,
          species: owner,
          value,
          turn: turn + Number(boundary || (early && !!rows.length)),
          opening: true,
          bySlot: !species,
        });
        continue;
      }
      if (percent ? +m[1] > 100 : +m[1] > +m[2]) continue;
      see(e.side, species, e.slot);
      const value = percent ? +m[1] + '%' : +m[1] + '/' + m[2];
      hp.push({
        time: e.time,
        side: e.side,
        species,
        value,
        turn: turn + Number(boundary),
        opening: e.time - lastDecision < 1.6,
      });
      if (
        lastMove &&
        !lastMove.named &&
        dex.moves.get(lastMove.move).target !== 'self' &&
        e.time - lastMove.time <= 8 &&
        lastMove.side !== e.side
      ) {
        lastMove.targets.add(species);
        lastMove.target = lastMove.targets.size === 1 ? species : '';
      }
    } else if (e.kind === 'effect') {
      const species = subject(e.owner).species;
      if (!species) continue;
      const hint = see(e.side, species);
      const item = find('items', e.text),
        ability = find('abilities', e.text);
      const possible = [];
      if (ability) possible.push({ species, side: e.side, ability, popup: true });
      if (item) possible.push({ species, side: e.side, item, popup: true });
      if (possible.length) observe(effects, e, rows.length ? turn : 0, [possible]);
      if (ability && !hint.ability) hint.ability = ability;
      else if (item && !hint.item) hint.item = item;
    } else if (e.kind === 'message') {
      const chosen = phrase(e);
      if (!chosen) continue;
      const { text, reading } = chosen;
      if (reading !== e) e = { ...e, text: reading.text, confidence: reading.confidence };
      const groups = readMessage(text, subject, find);
      const before = effects.length;
      observe(effects, e, rows.length ? turn : 0, groups);
      const during = lastMove && e.time - lastMove.time <= 10;
      if (during)
        for (const fact of effects.slice(before)) {
          if (
            fact.alternatives.some(a =>
              a.kinds.some(k => ['-supereffective', '-resisted', '-crit', '-immune', '-miss', '-block'].includes(k)),
            )
          )
            fact.after = toID(lastMove.move);
        }
      for (const candidates of groups) {
        const [fact] = candidates;
        const itemName = x =>
          x.item || (x.effect && dex.items.get(x.effect).exists ? dex.items.get(x.effect).name : undefined);
        const item = itemName(fact);
        if (item && fact.species && candidates.every(x => itemName(x) === item) && fact.kinds.includes('-enditem')) {
          const hint = see(fact.side, fact.species);
          if (!hint.item) hint.item = item;
        }
        if (
          during &&
          fact.species &&
          fact.side !== lastMove.side &&
          !['allAdjacent', 'allAdjacentFoes', 'all'].includes(dex.moves.get(lastMove.move).target) &&
          (fact.effect === toID(lastMove.move) ||
            candidates.some(
              a =>
                a.kinds.includes('-block') ||
                (!lastMove.named &&
                  a.kinds.includes('-unboost') &&
                  groups.every(group => group.every(x => x.species === fact.species))),
            ) ||
            fact.kinds.some(k => ['-supereffective', '-resisted', '-immune', '-miss', '-crit'].includes(k)))
        ) {
          if (!lastMove.named) lastMove.targets.clear();
          lastMove.named = true;
          lastMove.targets.add(fact.species);
          if (lastMove.targets.size === 1) lastMove.target = fact.species;
          else lastMove.target = '';
        }
      }
      let m;
      if (/battle (?:has )?ended due (?:to a|2) forfeit/i.test(text)) forfeit = true;
      else if (!broadcast && /^You defeated /i.test(text)) winner = 0;
      else if (!broadcast && /^You [lf]ost to /i.test(text)) winner = 1;
      else if ((m = /^(.*) sent out (.+)$|^Go[lI]?[!, ]+(.+)$/i.exec(text))) {
        const side = m[3] ? 0 : 1;
        const names = (m[2] || m[3]).split(/ and /i).map(x => {
          const species = subject(x).species;
          if (species) return species;
          const id = toID(x.split(/ the /i)[0]);
          if (id.length < 6 || id.length > 24) return '';
          const candidates = [...actors[side]].filter(
            s =>
              !active[side].includes(s) &&
              distance(toID(s), id) <= Math.floor(Math.max(id.length, toID(s).length) * 0.5),
          );
          if (candidates.length !== 1) return '';
          warnings.add('Check entrance at ' + e.time.toFixed(1) + 's • ' + x + ' → ' + candidates[0]);
          return candidates[0];
        });
        if (!names.some(Boolean)) {
          warnings.add('Check entrance at ' + e.time + 's');
          continue;
        }
        for (const [i, name] of names.entries()) {
          if (!name || active[side].includes(name)) continue;
          const out = withdrawn[side];
          if (out && !order[side].includes(out)) see(side, out, active[side][0] ? 1 : 0);
          const slot = out ? active[side].indexOf(out) : active[side].indexOf(null);
          if (rows.length || out) {
            if (out) row(e, side, out, 'switch', name);
            else rows.push({ time: e.time, side, turn, move: 'replace', species: name, target: '' });
          }
          see(side, name, slot >= 0 ? slot : i);
          withdrawn[side] = null;
        }
        lastMove = null;
      } else if ((m = /^(?:.* withdrew (.+)|(.+?),? (?:c[oa][mn]e back|switch out|that's enough).*)$/i.exec(text))) {
        const side = m[1] ? 1 : 0;
        withdrawn[side] = subject(m[1] || m[2]).species;
      } else if ((m = /^(.+?) (?:has Mega Evolved|is reacting)/i.exec(text))) {
        const [owner, item] = m[1].split(/[’']s /);
        const { species, side } = subject(owner);
        if (species) {
          pendingMega.add(side + species);
          if (item) see(side, species).item = find('items', item);
        }
      } else if ((m = /^(.+?) used (.+)$/i.exec(text))) {
        const { species, side } = subject(m[1]),
          move = find('moves', m[2]);
        if (!species || !move) {
          warnings.add('Check move at ' + e.time.toFixed(1) + 's • ' + e.text);
          continue;
        }
        // When the entrance was unreadable, a named lead's first move
        // still identifies a participant. Do not assign bench slots here.
        const width = format.includes('bss') ? 1 : 2;
        if (!active[side].includes(species) && order[side].length < width) {
          const slot = Array.from({ length: width }, (_, i) => i).find(i => !active[side][i]);
          if (slot != null) see(side, species, slot);
        }
        const hint = see(side, species);
        if (!hint.moves.includes(move)) hint.moves.push(move);
        const action = row(e, side, species, move);
        if (!action) continue;
        action.mega = pendingMega.delete(side + species);
        action.targets = new Set();
        const aim = targets.findLast(
          t => t.move === move && t.time > e.time - 45 && !side && active[0][t.slot] === species,
        );
        if (aim) action.target = active[aim.side][aim.position] || '';
        lastMove = action;
      } else if (/critical hit/i.test(text)) {
        const name = /critical hit on (.+)/i.exec(text)?.[1];
        const victim = name
          ? subject(name)
          : lastMove?.target
            ? { side: 1 - lastMove.side, species: lastMove.target }
            : {};
        if (
          !critical.some(
            c => c.turn === turn && c.species === victim.species && c.side === victim.side && e.time - c.time < 3,
          )
        )
          critical.push({ turn, time: e.time, ...victim });
      } else if ((m = /^(.+?) fainted/i.exec(text))) {
        const { species, side } = subject(m[1]);
        const slot = active[side].indexOf(species);
        if (slot >= 0) active[side][slot] = null;
        if (
          species &&
          !faints.some(f => f.turn === turn && f.side === side && f.species === species && e.time - f.time < 3)
        )
          faints.push({ side, species, turn, time: e.time });
        if (
          species &&
          lastMove &&
          e.time - lastMove.time <= 10 &&
          lastMove.side !== side &&
          !lastMove.target &&
          !lastMove.targets.size
        )
          lastMove.target = species;
      } else {
        if (/buffeted|restored|lost some|subsided/i.test(text)) lastMove = null;
        if (
          !groups.length &&
          /[a-z]{3,} .*[a-z]{3,}/i.test(text) &&
          e.confidence >= 65 &&
          !/choosing actions/i.test(text)
        )
          unread.push({ time: e.time, turn, text: e.text, confidence: e.confidence });
      }
    }
  }
  // The animation and resulting field effects precede the first attack.
  // Showdown prints these after |turn|, unlike the leads' entry effects.
  let evolvedBefore;
  for (const e of effects) {
    if (e.alternatives.some(a => a.kinds?.includes('-mega')))
      evolvedBefore = rows.find(r => r.time >= e.time && r.move !== 'replace');
    if (evolvedBefore && e.time <= evolvedBefore.time) e.turn = evolvedBefore.turn;
  }
  // Full HUD readings can precede the menu by several seconds. The
  // spectator feed has no menu at all. Take the last stable display in the
  // gap before each turn, leaving in-motion bars as raw observations only.
  const openings = new Map();
  for (const r of rows) if (r.move !== 'replace' && !openings.has(r.turn)) openings.set(r.turn, r.time);
  for (const [t, time] of openings) {
    const earlier = rows.findLast(r => r.turn < t && r.move !== 'replace');
    const before = earlier ? earlier.time + 4 : -Infinity;
    const visible = hp.filter(h => h.time < time && h.time > before && time - h.time < 50);
    const groups = new Map();
    for (const h of visible) {
      const bucket = Math.round(h.time * 2);
      if (!groups.has(bucket)) groups.set(bucket, []);
      groups.get(bucket).push(h);
    }
    for (const group of groups.values()) {
      if (!group.some(h => h.side === 0) || !group.some(h => h.side === 1)) continue;
      for (const h of group) {
        h.turn = t;
        h.opening = true;
      }
    }
    // The scanner suppresses unchanged fields independently. A reading
    // can lag the other three by a second, even with a fully visible HUD.
    // Accept a missing card only if it repeats in the same decision gap.
    const windows = visible.filter(h => h.opening && h.turn === t);
    // OCR can confuse one digit of the maximum. Repeated readings with
    // the same current HP during this decision can supply the other pair.
    for (const h of visible) {
      if (h.opening || !h.value.includes('/')) continue;
      if (
        windows.some(
          w =>
            w.side === h.side &&
            w.species === h.species &&
            w.value.split('/')[0] === h.value.split('/')[0] &&
            h.time > w.time &&
            h.time - w.time <= 10,
        )
      ) {
        h.turn = t;
        h.opening = true;
      }
    }
    const missing = new Map();
    for (const h of visible) {
      if (windows.some(w => w.species === h.species && w.side === h.side)) continue;
      if (!windows.some(w => Math.abs(h.time - w.time) <= 2.1)) continue;
      const k = [h.side, h.species, h.value].join('/');
      const prior = missing.get(k);
      if (!prior) missing.set(k, h);
      else if (h.time - prior.time >= 1) {
        prior.opening = h.opening = true;
        prior.turn = h.turn = t;
      }
    }
  }
  // Only fill missing readings at a decision. A complete reading of
  // that participant takes precedence over every partial alternative.
  const keyOf = h => [h.turn, h.side, h.species].join('/');
  const complete = new Set(hp.filter(h => h.opening).map(keyOf));
  for (const h of fallbackHP) if (!complete.has(keyOf(h))) hp.push(h);
  if (hp.some(h => h.bySlot || h.value.endsWith('/?')))
    warnings.add('Check partial HP readings. An unreadable name uses the active slot. ? marks an unreadable maximum.');
  hp.sort((a, b) => a.time - b.time);
  // A single blurred frame just before the turn shouldn't replace a
  // stable reading. Keep every observation, including suppressed votes.
  const decisions = new Map();
  // For a repeated numerator, prefer the maximum most often visible for
  // this Pokémon across the recording. Only select a pair actually read.
  const maxima = new Map();
  const maxKey = h => [h.side, h.species, h.value.split('/')[1]].join('/');
  for (const h of hp) if (h.value.includes('/')) maxima.set(maxKey(h), (maxima.get(maxKey(h)) || 0) + 1);
  const support = group => maxima.get(maxKey(group[0])) || 0;
  for (const h of hp) {
    if (!h.opening) continue;
    const k = [h.turn, h.side, h.species].join('/');
    if (!decisions.has(k)) decisions.set(k, new Map());
    const readings = decisions.get(k);
    if (!readings.has(h.value)) readings.set(h.value, []);
    readings.get(h.value).push(h);
  }
  for (const readings of decisions.values()) {
    if (readings.size < 2) continue;
    const votes = [...readings.values()];
    const byCurrent = new Map();
    for (const group of votes) {
      const current = group[0].value.split('/')[0];
      byCurrent.set(current, (byCurrent.get(current) || 0) + group.length);
    }
    const total = group => byCurrent.get(group[0].value.split('/')[0]);
    const [chosen, others] = votes.sort(
      (a, b) =>
        total(b) - total(a) ||
        support(b) - support(a) ||
        b.length - a.length ||
        (a[0].bySlot && b[0].bySlot ? a[0].time - b[0].time : b.at(-1).time - a.at(-1).time),
    );
    const h = chosen.at(-1);
    hpWarnings[[h.turn, h.side, h.species].join('/')] =
      'Turn ' +
      h.turn +
      ' • ' +
      h.species +
      ' • conflicting HP ' +
      [...readings.keys()].join(', ') +
      '. Trying ' +
      h.value +
      (total(chosen) === total(others) && support(chosen) === support(others) && chosen.length === others.length
        ? ' (tied).'
        : '.');
    for (const group of readings.values())
      if (group !== chosen)
        for (const x of group) {
          x.opening = false;
          x.alternative = true;
        }
  }
  for (const [side, team] of hints.entries()) {
    for (const species of team.keys()) {
      const maxima = new Set(
        hp
          .filter(h => h.side === side && h.species === species && h.value.includes('/') && !h.value.endsWith('/?'))
          .map(h => h.value.split('/')[1]),
      );
      if (maxima.size > 1) warnings.add(species + ' • conflicting HP maxima ' + [...maxima].join(', '));
    }
  }
  const lines = rows.map(r =>
    [r.turn, 'P' + (r.side + 1), r.species, r.move + (r.mega ? ' +mega' : ''), r.target].join(' | ').trim(),
  );
  for (let side = 0; side < 2; side++) {
    const known = Teams.import(teams[side] || '') || [];
    if (!order[side].length && known.length) warnings.add('Check P' + (side + 1) + ' leads. Using team order.');
    if (known.length && !order[side].length)
      order[side] = known.slice(0, format.includes('bss') ? 3 : 4).map(s => s.species);
  }
  if (broadcast) warnings.add('Broadcast turn boundaries and player sides need review.');
  for (const id of pendingMega) {
    const species = id.slice(1),
      side = Number(id[0]);
    const hint = hints[side].get(species);
    if (hint) hint.mega = true;
  }
  return {
    endpoints: betweenMoves(rows, hp, faints, effects),
    effects,
    unread,
    faints,
    winner,
    forfeit,
    hpWarnings,
    critical,
    times: rows.map(r => r.time),
    // Only offer the selector for moves with a selectable recipient.
    targetable: rows.map(
      r =>
        !['switch', 'replace'].includes(r.move) &&
        ['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf'].includes(dex.moves.get(r.move).target),
    ),
    timeline: lines.join('\n'),
    order: order.map(a => a.join(', ')),
    hints: hints.map(m => [...m.values()]),
    hp,
    warnings: [...warnings],
  };
}

// Adapt only the hidden training guess. Every result still has to pass
// the format validator. A conflict with supplied points stays visible.
function withHP(evs, hp, { budget, cap }) {
  const next = { ...evs, hp };
  let excess = hp - (evs.hp || 0);
  for (const stat of stats.slice(1)) {
    const cut = Math.min(Math.max(0, excess), next[stat] || 0);
    if (cut) {
      next[stat] -= cut;
      excess -= cut;
    }
  }
  // Preserve the usage spread's largest investments first. Only these
  // invented training guesses spend the full budget. Never fill a card.
  let left = budget - Object.values(next).reduce((sum, n) => sum + n, 0);
  for (const stat of stats.slice(1).sort((a, b) => (evs[b] || 0) - (evs[a] || 0))) {
    const n = next[stat] || 0;
    const add = Math.min(left, cap - n);
    next[stat] = n + add;
    left -= add;
  }
  return next;
}

export function prepare(format, teams, order, timeline, hints, date, hp = []) {
  const { dex, validator } = dictionary(format);
  const training = trainingFor(format);
  if (timeline.length > 40000 || teams.some(t => t.length > 40000)) throw new Error('Use one battle per import.');
  const alternatives = [[], []],
    abilityTrials = [[], []],
    speedTrials = [[], []];
  const snapshot = formatGuesses(format, date);
  const spreads = snapshot?.spreads || (!date && format.includes('vgc') ? prior.spreads : undefined);
  const actions = timeline
    .split('\n')
    .filter(x => x.trim())
    .map((line, i) => {
      const [n, p, actor, choice = '', target = ''] = line.split('|').map(v => v.trim());
      const side = ['P1', 'P2'].indexOf(p?.toUpperCase());
      const move = choice.replace(/\s*\+mega$/i, '');
      if (
        !/^[1-9]\d?$/.test(n) ||
        side < 0 ||
        !actor ||
        !(['switch', 'replace'].includes(move) || dex.moves.get(move).exists)
      )
        throw new Error('Check action line ' + (i + 1) + ' • ' + line);
      return { turn: +n, side, actor, move, target, mega: move !== choice };
    });
  for (const [i, a] of actions.entries()) {
    if (i && a.turn < actions[i - 1].turn) throw new Error('Place actions in turn order.');
    if (
      !a.target &&
      actions.some(
        b => b.turn === a.turn + 1 && b.side === a.side && b.actor === a.actor && b.move === a.move && b.target,
      )
    ) {
      a.later = actions.find(
        b => b.turn === a.turn + 1 && b.side === a.side && b.actor === a.actor && b.move === a.move && b.target,
      ).target;
    }
  }
  const warnings = [],
    picked = validator.ruleTable.pickedTeamSize;
  if (/regm[bc]/.test(format) || (date && date < '2026-12-02'))
    warnings.push('Older footage may use different rules or balance values. This uses the bundled simulator.');
  const selected = [];
  const calculator = new Battle({ formatid: format });
  try {
    const sides = teams.map((text, side) => {
      const supplied = Teams.import(text.trim()) || [];
      const key = x => toID(dex.species.get(x).baseSpecies || x);
      const chosen = order[side]
        .split(',')
        .map(x => x.trim())
        .filter(Boolean);
      const names = [
        ...new Set([
          ...chosen,
          ...actions.filter(a => a.side === side).flatMap(a => (a.move === 'switch' ? [a.actor, a.target] : [a.actor])),
        ]),
      ];
      const roster = new Map();
      for (const species of names) {
        if (!dex.species.get(species).exists) throw new Error('Check P' + (side + 1) + ' species “' + species + '”');
        roster.set(key(species), blank(dex.species.get(species).name));
      }
      if (!names.length) for (const s of supplied.slice(0, picked)) names.push(s.species);
      if (names.length < picked)
        warnings.push(
          'P' +
            (side + 1) +
            ' • guessed ' +
            (picked - names.length) +
            (picked - names.length === 1 ? ' team selection slot' : ' team selection slots'),
        );
      if (new Set(chosen.map(key)).size !== chosen.length)
        throw new Error('P' + (side + 1) + ' • duplicate Pokémon in team order');
      if (roster.size > picked)
        throw new Error('P' + (side + 1) + ' has too many participants. Check the names and bring order.');
      for (const h of hints[side])
        if (roster.has(key(h.species)) || (!supplied.length && roster.size < 6))
          roster.set(key(h.species), { ...h, moves: [] });
      if (new Set(supplied.map(s => key(s.species))).size !== supplied.length)
        throw new Error('Check duplicate members of team ' + (side + 1));
      for (const s of supplied) {
        if (!dex.species.get(s.species).exists) throw new Error('Check team species “' + s.species + '”');
        roster.set(key(s.species), { ...blank(s.species), ...s });
      }
      if (roster.size > validator.ruleTable.maxTeamSize)
        throw new Error('Check P' + (side + 1) + ' species against the supplied team.');
      if (roster.size < (validator.format.gameType === 'doubles' ? 2 : 1))
        throw new Error('Add the leads for P' + (side + 1) + '.');
      const incomplete = [];
      const seeds = [...roster.values()].map(s => {
        const read = supplied.some(t => key(t.species) === key(s.species));
        const moves = actions
          .filter(a => a.side === side && key(a.actor) === key(s.species) && !['switch', 'replace'].includes(a.move))
          .map(a => a.move);
        const providedMoves = s.moves.length;
        if (!providedMoves) s.moves = [...new Set(moves)];
        if (s.mega) warnings.push(s.species + ' • Mega Evolution seen without an executed move');
        if (read && providedMoves && s.ability && s.nature && s.evs) s.complete = true;
        if (!s.complete) incomplete.push(s.species);
        return {
          ...s,
          boxes: {
            ability: s.ability ? 'read' : 'assumed',
            item: s.item ? 'read' : 'assumed',
            nature: s.nature ? 'read' : 'unknown',
          },
        };
      });
      for (const seed of seeds) {
        if (!seed.menu) continue;
        const proposal = { ...seed, moves: seed.menu };
        if (seed.moves.every(m => seed.menu.includes(m)) && guessTeam(format, [proposal], date, { trial: true })[0])
          seed.moves = seed.menu;
        else warnings.push(seed.species + ' • ignored conflicting move menu');
      }
      const remaining = validator.ruleTable.minTeamSize - seeds.length;
      if (remaining > 0) {
        warnings.push('P' + (side + 1) + ' • added ' + remaining + ' unseen team members');
        const pool = Object.keys(spreads || {})
          .sort((a, b) => spreads[b][0][2] - spreads[a][0][2])
          .concat(dex.species.all().map(s => s.name));
        for (const name of pool) {
          if (seeds.length >= validator.ruleTable.minTeamSize) break;
          const sp = dex.species.get(name);
          if (sp.isNonstandard || sp.battleOnly || seeds.some(s => key(s.species) === key(name))) continue;
          const seed = {
            ...blank(name),
            name: 'Unseen ' + (seeds.length + 1),
            boxes: { item: 'assumed', ability: 'assumed' },
          };
          if (guessTeam(format, [seed], date, { trial: true })[0]) seeds.push(seed);
        }
      }
      let team;
      try {
        team = guessTeam(format, seeds, date);
      } catch (error) {
        // A popup can be a copied ability or a transferred item. Keep the
        // reading in the draft and relax only automatic equipment guesses.
        let changed = false;
        for (const seed of seeds) {
          if (supplied.some(s => key(s.species) === key(seed.species)) || (!seed.item && !seed.ability)) continue;
          if (guessTeam(format, [seed], date, { trial: true })[0]) continue;
          warnings.push(seed.species + ' • check item or ability');
          seed.item = seed.ability = '';
          seed.boxes.item = seed.boxes.ability = 'assumed';
          changed = true;
        }
        if (!changed) throw error;
        team = guessTeam(format, seeds, date);
      }
      if (incomplete.length)
        warnings.push('P' + (side + 1) + ' • filled missing set details for ' + incomplete.join(', '));
      for (const [i, s] of team.entries()) {
        if (seeds[i].complete) {
          team[i] = seeds[i];
          continue;
        }
        if (!seeds[i].ability)
          abilityTrials[side][i] = [...new Set(Object.values(dex.species.get(s.species).abilities))].filter(
            a => a !== s.ability,
          );
        const candidates = usualSpreads(spreads, dex, s).slice(0, 40);
        const spread = candidates[0];
        if (!s.nature) s.nature = spread?.nature || 'Serious';
        if (!s.evs || !Object.values(s.evs).some(Boolean)) s.evs = spread?.evs || { hp: 1 };
        let preferred;
        const readings = hp.filter(h => h.side === side && h.species === s.species && h.value.includes('/'));
        if (!seeds[i].evs && readings.length) {
          const counts = new Map();
          for (const r of readings) {
            // An unreadable maximum can suggest a starting point only.
            // Grade against the current value alone.
            const max = r.value.endsWith('/?') ? parseInt(r.value) : Number(r.value.split('/')[1]),
              points = hpGuess(calculator, s, max);
            if (points !== undefined) counts.set(points, (counts.get(points) || 0) + 1);
          }
          const best = [...counts].sort((a, b) => b[1] - a[1])[0];
          if (best) {
            preferred = best[0];
            const next = withHP(s.evs, preferred, training);
            if (Object.values(next).some(Boolean)) s.evs = next;
          }
        }
        if (!seeds[i].evs && !candidates.length) s.evs = withHP(s.evs, preferred ?? s.evs.hp, training);
        if (!seeds[i].evs && candidates.length) {
          const choices = candidates
            .filter(c => preferred === undefined || c.evs.hp === preferred)
            .map(c => ({ ...c, evs: withHP(c.evs, c.evs.hp, training) }));
          // Keep the observed maximum HP in every alternative, even when
          // there is only one matching spread in the usage snapshot.
          const existing = choices.length;
          if (preferred !== undefined && existing < 6)
            for (const c of candidates) {
              if (c.evs.hp === preferred) continue;
              const evs = withHP(c.evs, preferred, training);
              choices.push({ ...c, evs });
            }
          if (seeds[i].nature) for (const c of choices) c.nature = seeds[i].nature;
          alternatives[side][i] = choices;
          if (choices.length) Object.assign(s, { evs: choices[0].evs, nature: choices[0].nature || s.nature });
        }
        if (!seeds[i].evs) {
          // When usage supplies no examples, avoid always filling Attack
          // and Defense on a special attacker just because they sort first.
          // Propose both training priorities and let the simulator grade them.
          if (!alternatives[side][i]?.length) {
            const guesses = [];
            for (const focus of ['spa', 'atk']) {
              for (const plus of [focus, 'spe']) {
                const minus = focus === 'atk' ? 'spa' : 'atk';
                const nature =
                  seeds[i].nature || dex.natures.all().find(n => n.plus === plus && n.minus === minus)?.name;
                const evs = withHP({ [focus]: training.cap, spe: training.cap }, preferred ?? s.evs.hp ?? 0, training);
                guesses.push({ evs, nature });
              }
            }
            alternatives[side][i] = guesses;
          }
          // Usage can have no fast (or no slow) sample for a rare species.
          // Let Showdown test both ends with the HP investment preserved.
          speedTrials[side][i] = [training.cap, 0].map(spe => {
            const evs = { ...s.evs, hp: preferred ?? (spe ? 0 : s.evs.hp), spe };
            let left = training.budget - (evs.hp || 0) - spe;
            const keys = stats.slice(1, -1).sort((a, b) => (s.evs[b] || 0) - (s.evs[a] || 0));
            for (const k of keys) {
              evs[k] = Math.min(left, training.cap);
              left -= evs[k];
            }
            const minus = evs.atk > evs.spa ? 'spa' : 'atk';
            const nature =
              seeds[i].nature ||
              dex.natures
                .all()
                .find(n => (spe ? n.plus === 'spe' && n.minus === minus : n.minus === 'spe' && n.plus === keys[0]))
                ?.name ||
              s.nature;
            return { evs, nature };
          });
        }
      }
      const valid = checkedTeam(format, team, 'P' + (side + 1));
      const indices = [
        ...new Set([...names.map(x => valid.findIndex(s => key(s.species) === key(x))), ...valid.keys()]),
      ].slice(0, picked);
      if (indices.includes(-1)) throw new Error('Check team order for P' + (side + 1));
      selected.push(indices.map(i => i + 1).join(''));
      return valid;
    });
    return { sides, selected, actions, warnings, alternatives, abilityTrials, speedTrials, training };
  } finally {
    calculator.destroy();
  }
}
