/**
 * Where an observed battle comes from.
 *
 * Three shapes arrive here and all reduce to the same thing: a format id, both
 * players' names, both packed teams, and the protocol lines someone watched.
 *
 *   - a `.log.json` written by our own server. Carries the input log, so the
 *     real seed and both packed teams are readable, and its `log` is the
 *     omniscient view (exact HP on both sides).
 *   - a `.html` replay saved from play.pokemonshowdown.com. Carries no input
 *     log and no seed. HP is exact for whichever player uploaded it and a
 *     Champions percentage for the other. Teams come from the `|showteam|`
 *     lines, which carry species, item, ability, four moves, nature, gender and
 *     level - but an EMPTY EVs field, so stat points must be supplied.
 *   - a replay link's `.json` (the link with `.json` appended), as
 *     replay.pokemonshowdown.com serves it. The same log as a saved page, from
 *     the spectator's view: both sides as percentages.
 *
 * Nothing here interprets a battle. It only normalises the source.
 */

import fs from 'fs';

import { createRequire } from 'module';

import { expandedFormat } from './formats.mjs';
import { abilitiesByStatus, broughtForward, completeRoster, eventIVsWhenPlayed, guessTeam, poweredBase, replayMovePool, teamInLogOrder, trainingFor, zMoveOptions } from './replay-teams.mjs';
import { formatGuesses, formesShownAs, shownAbilities } from './inference/usage.mjs';
import { blockedCopy, delayedEnergy, delayedTarget, inTodaysLines } from './older-logs.mjs';
import { CLAUSE_FIRST, clauseFirst } from './historical-printing.mjs';
import { BLOCKED_ITEM, EXIT_NAME, revealedLeaving, BENCHED_NAME, keptName, SILENT_DELAY, delayWasSilent, SILENT_CHARGE, chargeWasSilent, DELAYED_ENERGY, EARLY_HINT, earlierHint, DISGUISED_HINT, disguisedHint, ONE_MORE, ROUNDED_DOWN, SECOND_IMMUNITY, secondImmunity, SHARE_FIRST, SILENT_FLASH, flashWasSilent, SILENT_GUARD, guardWasSilent } from './historical-printing.mjs';
import { LAST_DELAY, lastDelay, LAST_ENTRY, lastEntry } from './historical-printing.mjs';
import { outOfOrder } from './shown-order.mjs';
import { announcedMove, curedInOrder, hpNumbers, illusionStays, permutations, unmaskIllusion, unsettledStays } from './protocol.mjs';

const require = createRequire(import.meta.url);
const { Battle, Dex, Teams, TeamValidator, toID } = require('pokemon-showdown');

/** Pull the protocol log out of a saved replay page. */
function logFromReplayHtml(html) {
  const match = /<script[^>]*battle-log-data[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error('no battle-log-data script in the replay page');
  return match[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    // the page escapes forward slashes so `</script>` cannot appear inside it,
    // and a page saved on Windows leaves a `\r` on every line - which silently
    // fails every string comparison downstream
    .map(line => line.replace(/\\\//g, '/').replace(/\r$/, ''));
}

export function customRules(lines) {
  return lines.some(line =>
    /^\|raw\|<div class="infobox"><details[^>]*><summary><strong>\d+ custom rules?:<\/strong>/.test(line));
}

/** `|tier|[Gen 9 Champions] VGC 2026 Reg M-B (Bo3)` -> `gen9championsvgc2026regmb` */
export function formatFromTier(lines) {
  const tier = lines.find(l => l.startsWith('|tier|'));
  if (!tier) throw new Error('replay has no |tier| line, so the format is unknown');
  const name = tier.slice('|tier|'.length).replace(/\s*\(Bo\d+\)\s*$/, '');
  const formatid = toID(name);
  // Showdown keeps the ladder's tier label even when a tournament
  // changes its bans or clauses. Never run those teams under the base
  // rules and never execute format instructions taken from a saved page.
  if (expandedFormat(formatid) && customRules(lines)) {
    throw new Error(`This battle changed the rules of ${name}. Only the standard format is supported. Choose a replay without custom rules.`);
  }
  return formatid;
}

/**
 * What made a trap (Whirlpool) take more each turn than it does by itself, or hold for
 * longer: the items Showdown asks its source for, by the line that tells of the start.
 */
function tightened(dex, lines, unfinished) {
  const trap = dex.conditions.get('partiallytrapped'), held = new Map(), hp = new Map(), items = new Map();
  if (!trap.onResidual) return items;
  const who = name => `${name.slice(0, 2)}${name.slice(name.indexOf(':'))}`;
  // The share it takes and how many turns it can take that, by whether its source holds what it is asked for.
  const read = (holds) => {
    const asked = [], source = { hasItem: id => { asked.push(id); return holds; }, hasAbility: () => false, isActive: true, hp: 1, activeTurns: 1 };
    const state = { source, sourceEffect: { id: '' } }, foe = { baseMaxhp: 1, maxhp: 1, hp: 1, volatiles: {} };
    let share = 0;
    trap.onStart?.call({ add() {}, effectState: state }, foe, source);
    const [strength] = asked.splice(0);
    trap.onResidual.call({ add() {}, damage: (x) => { share = x; }, effectState: state }, foe);
    const lasts = trap.durationCallback?.call({ random: (low, high) => high - 1 }, foe, source) ?? trap.duration;
    return { share, strength, turns: lasts - 1, length: asked[0] };
  };
  const [bare, more] = [false, true].map(read);
  for (const [at, line] of lines.entries()) {
    const [, kind, name = '', shown = ''] = line.split('|');
    if (!/^p[12][a-d]?: /.test(name)) continue;
    if (kind === '-activate' && dex.moves.get(shown.replace(/^move: /, '')).volatileStatus === trap.id) held.set(who(name), { at, turns: 0 });
    const token = /^(?:switch|drag|replace)$/.test(kind) ? line.split('|')[4] : /^-(?:damage|heal|sethp)$/.test(kind) ? shown : undefined;
    if (/^(?:switch|drag)$/.test(kind)) held.delete(who(name));
    if (token === undefined) continue;
    const start = held.get(who(name)), [before, of] = String(hp.get(who(name))).split('/').map(parseFloat), after = parseFloat(token);
    hp.set(who(name), token);
    if (!start || kind !== '-damage' || !line.includes('|[partiallytrapped]')) continue;
    if (++start.turns > bare.turns && start.turns <= more.turns && more.length) items.set(start.at, more.length);
    // The last of its HP can be less than the share, and what is shown hides up to a point at each end.
    const hidden = of === 100 || of === 48 ? 1 : 0, least = (before - after - hidden) / of;
    if (more.strength && (hidden ? least >= bare.share : least > bare.share) && least <= more.share) {
      // A knockout gives only a lower bound. If even that needs
      // the larger share, try its item without requiring it.
      if (after > 0) items.set(start.at, more.strength);
      else if (after === 0 && unfinished) unfinished.set(start.at, more.strength);
    }
  }
  return items;
}

/**
 * What let a weather, a terrain or a screen last longer than it does by itself: the
 * items Showdown asks its source for when it sets how long it lasts, each by the line
 * that tells of the start. With them what made a trap stronger.
 */
function lengthened(dex, lines, unfinished, unextended) {
  const since = new Map(), items = tightened(dex, lines, unfinished);
  let turn = 0, residual = false;
  const ask = ({ at, effect }, pool) => {
    const source = { hasItem: id => { pool.set(at, id); return false; }, hasAbility: () => false };
    effect.durationCallback.call({}, source, source, null);
  };
  const ending = new Set(lines.flatMap((line, at) => (line === '|upkeep' ? [lines.lastIndexOf('|', at)] : [])));
  for (const [at, line] of lines.entries()) {
    const [, kind, first = '', second = ''] = line.split('|');
    if (kind === '-swapsideconditions') {
      const sides = [...since].filter(([key]) => /^p[12] /.test(key));
      for (const [key] of sides) since.delete(key);
      for (const [key, from] of sides) since.set((key[1] === '1' ? 'p2' : 'p1') + key.slice(2), from);
    }
    // Showdown collects the residual handlers at the last separator before upkeep.
    // Effects started by those handlers first count down next turn.
    if (kind === 'upkeep') { turn++; residual = false; }
    else if (kind === '' && line === '|') residual = ending.has(at);
    else if (kind === '-end' && delayedTarget(line, dex)) residual = true;
    if (!/^-(?:weather|(?:side|field)(?:start|end))$/.test(kind)) continue;
    const place = kind.startsWith('-side') ? first.slice(0, 2) : kind.slice(1, 6);
    const name = kind.startsWith('-side') ? second : first, key = `${place} ${toID(name.replace(/^move: /, ''))}`;
    if (kind === '-weather' ? !line.includes('[upkeep]') && name !== 'none' : kind.endsWith('start')) {
      if (kind === '-weather') for (const old of since.keys()) if (old.startsWith(place)) since.delete(old);
      const effect = kind === '-weather' ? dex.conditions.get(name) : dex.moves.get(name.replace(/^move: /, '')).condition;
      // One that an ability brought could stay for good.
      const by = dex.abilities.get(/\|\[from\] ability: ([^|]+)/.exec(line)?.[1] || ''), state = { duration: effect?.duration };
      if (kind === '-weather' && by.exists) effect.onFieldStart?.call({ gen: dex.gen, effectState: state, add() {} }, null, null, by);
      if (state.duration) since.set(key, { at, turn: turn + Number(residual), effect, ticks: kind === '-weather' ? 0 : null });
      else since.delete(key);
      continue;
    }
    const active = kind === '-weather' ? [...since.keys()].find(old => old.startsWith(place)) : key;
    const start = since.get(active);
    // It ends in the last of its turns, and is still up at the end of any earlier one.
    const ended = kind !== '-weather' || name === 'none';
    if (ended) since.delete(active);
    if (!start?.effect.durationCallback) continue;
    // A weather can begin even after residual handlers ran, for
    // example on a knockout. Count its own upkeeps and final end line.
    const elapsed = start.ticks === null ? turn - start.turn + 1 : ++start.ticks;
    if (elapsed > start.effect.duration || !ended && elapsed === start.effect.duration) ask(start, items);
    else if (unextended && ended && elapsed === start.effect.duration) ask(start, unextended);
  }
  // With no end line before the recording stops, a missing announcement
  // can suggest a longer duration. Keep the item a guess.
  if (unfinished) for (const start of since.values()) {
    if (start.ticks == null && start.effect.durationCallback && turn - start.turn >= start.effect.duration) ask(start, unfinished);
  }
  return items;
}

/**
 * The clauses a log lists as in force that today's format no longer has, and
 * today's that it does not list. Each clause prints its own line when a battle begins.
 */
function clausesThen(dex, rules, lines) {
  const name = text => toID(text.split(':')[0]);
  const printed = new Map(lines.filter(line => line.startsWith('|rule|')).map(line => [name(line.slice(6)), line])), then = new Set(printed.keys());
  if (!then.size) return [];
  const now = new Set(), gone = [];
  for (const id of rules.keys()) {
    const { onBegin } = dex.formats.get(id), shown = [];
    if (!/^\w+$/.test(id) || !onBegin) continue;
    try { onBegin.call({ add: (kind, text) => { if (kind === 'rule') shown.push(name(text)); }, getAllPokemon: () => [], sides: [], ruleTable: rules }); } catch { /* it printed first */ }
    for (const one of shown) now.add(one);
    if (shown.length && !shown.some(one => then.has(one))) gone.push(id);
  }
  // One that stands for several takes them with it: those the log lists come back.
  const parts = new Set(gone.flatMap(id => (dex.formats.get(id).ruleset || []).map(toID)));
  // Some come with a number, which their line says (Item Clause: Limit 1 of each item).
  const asRule = (one) => {
    const id = [one, one.replace(/^\d+/, '')].find(id => dex.formats.get(id).exists), rule = dex.formats.get(id);
    if (!id || !['Rule', 'ValidatorRule'].includes(rule.effectType)) return [];
    if (!rule.hasValue) return rules.has(id) && !parts.has(id) ? [] : [id];
    const value = /: Limit (\d+) /.exec(printed.get(one))?.[1];
    return value ? [`${id}=${value}`] : [];
  };
  const back = [...then].filter(one => parts.has(one) || !now.has(one)).flatMap(asRule);
  return [...gone.filter(id => !parts.has(id) && !back.some(rule => rule.startsWith(`${id}=`))).map(id => `!${id}`), ...back];
}

// When Showdown rounded down the HP it printed (historical-printing.mjs): from and until, on its main server and the tournament one. Others never did.
const ROUNDED = { '': [Date.UTC(2026, 3, 25, 22, 40), Date.UTC(2026, 4, 1, 18, 33)], smogtours: [Date.UTC(2026, 3, 27, 14), Date.UTC(2026, 4, 4, 12)] };
// What one at full HP has left of it shows how it was rounded where it lost a sixteenth, an eighth
// or a sixth: 93%, 87% and 83% are rounded down, 95%, 88% and 84% up, and 94% can be either.
// So does the half that Super Fang takes: 51% is rounded up.
function roundedFromFull(lines) {
  const full = new Set();
  let halved = false;
  for (const line of lines) {
    const [, kind, who, what, hp, from] = line.split('|');
    if (['switch', 'drag'].includes(kind)) { if (hp?.startsWith('100/100')) full.add(who); else full.delete(who); }
    if (kind === 'move') halved = ['Super Fang', "Nature's Madness", 'Ruination'].includes(what);
    if (kind !== '-damage') continue;
    if (halved && full.has(who) && !hp && /^51\/100(?![gyr])/.test(what)) return false;
    const share = full.delete(who) && /^\[from\] (?:Stealth Rock|Spikes|Sandstorm|brn)$/.test(hp || from || '') && /^(93|95|87|88|83|84)\/100(?![gyr])/.exec(what)?.[1];
    if (share) return ['93', '87', '83'].includes(share);
  }
}
function roundedDown(dex, lines, server, uploadtime) {
  // A replay without turn clocks can still show which display was
  // used. The upload window alone cannot date the battle.
  const played = battleDateOf(lines);
  const date = played ? Date.parse(played) : uploadtime * 1000;
  const during = (from, until) => date >= from && date < until;
  if (!played && !during(...ROUNDED[server] || [])) return false;
  if (!during(ROUNDED[''][0], ROUNDED.smogtours[1]) || dex.currentMod.startsWith('champions')) return false;
  const said = lines.flatMap(line => /^\|(?:switch|drag|-damage|-heal|-sethp)\|.*?\|(?:[^|]*\|)?(?:50|20)\/100([gyr]?)(?: |\||$)/.exec(line)?.slice(1) || []);
  return said.length ? said.some(Boolean) : roundedFromFull(lines) ?? (!!played && during(...ROUNDED[server] || []));
}

// 3b4a2c9bf on 25 June fixed a few whole percentages printed as the
// next one. The main server still printed the old way at 22:42:57 UTC
// on 29 June. Keep the previous cutoffs for unknown and other servers.
const NEXT_ONE = new RegExp(`^\\|(?:switch|drag|-damage|-heal|-sethp)\\|.*\\|(?:${ONE_MORE.join('|')})/100(?: |\\||$)`);
function sharedFirst(dex, lines, server, id) {
  const date = Date.parse(battleDateOf(lines));
  const old = server ? date < Date.UTC(2025, 5, 26) :
    date <= (/^gen\d/.test(id) ? Date.UTC(2025, 5, 29, 22, 42, 57) : Date.UTC(2025, 5, 26, 11, 47, 5));
  return old && !dex.currentMod.startsWith('champions') && lines.some(line => NEXT_ONE.test(line));
}

// Gen 3 OU allowed Quick Claw until 12 June 2026.
const CLAWS_GONE = Date.UTC(2026, 5, 13);
const clawed = (dex, rules, lines, formatid) => dex.gen === 3 && rules.isBanned('item:quickclaw') && Date.parse(battleDateOf(lines)) < CLAWS_GONE &&
  outOfOrder(dex, lines, species => Math.min(...Array.from(replayMovePool(dex, formatid, species.id) || [''], id => (id ? dex.moves.get(id).priority : -Infinity))));

/** The format with the Pokemon that its rules do not have but the preview of this battle shows. */
export function withPreviewed(formatid, lines) {
  const dex = Dex.forFormat(formatid), rules = dex.formats.getRuleTable(dex.formats.get(formatid));
  const shown = lines.filter(line => line.startsWith('|poke|')).map(line => dex.species.get(parseDetails(line.split('|')[3]).species.replace(/-\*$/, '')));
  const lifted = [...new Set(shown.filter(species => species.isNonstandard && !rules.has(`+pokemon:${species.id}`)).map(species => `+pokemon:${species.id}`))];
  return lifted.length ? `${formatid}${formatid.includes('@@@') ? ',' : '@@@'}${lifted.join()}` : formatid;
}

/**
 * The format as it was when the replay was made. Its clauses are those the log lists.
 * Of the bans made since, only what a public line shows and today's rules refuse is
 * let back in: a Pokemon on the preview, a Mega Evolution, a chosen move, an effect
 * that only an item lets last so long or an order that no usual Speeds give. Showdown takes
 * such exceptions in the format's name, so its own validator and battles apply them.
 */
export function formatWhenPlayed(formatid, lines, id = '', uploadtime) {
  const flash = formatid.startsWith('gen9champions') && flashWasSilent(lines, Date.parse(battleDateOf(lines))) &&
    lines.some(line => line.startsWith('|poke|') &&
      Object.values(Dex.forFormat(formatid).species.get(parseDetails(line.split('|')[3]).species).abilities).includes('Flash Fire'));
  if (!expandedFormat(formatid)) return flash ? `${formatid}@@@${toID(SILENT_FLASH)}` : formatid;
  const dex = Dex.forFormat(formatid), rules = dex.formats.getRuleTable(dex.formats.get(formatid));
  // A tournament can have a preview where the format has none. It says how many of them can come along.
  const picked = Number(/^\|teampreview\|(\d+)$/.exec(lines.find(line => line.startsWith('|teampreview')) || '')?.[1]);
  // A tournament can show a larger bench than the number to be picked.
  const previewSize = picked && picked <= rules.maxTeamSize && lines.includes('|rated|Tournament battle') ?
    Math.max(...['p1', 'p2'].map(side => lines.filter(line => line.startsWith(`|poke|${side}|`)).length)) : 0;
  // Some older tournaments announced larger rosters only at team selection.
  const announcedSize = Math.max(...['p1', 'p2'].map(side => Number(lines.find(line => line.startsWith(`|teamsize|${side}|`))?.split('|')[3] || 0)));
  const size = Math.max(previewSize, announcedSize <= 24 ? announcedSize : 0);
  // A tournament can put everyone at one level.
  const levels = new Set(lines.filter(line => line.startsWith('|poke|')).map(line => Number(/, L(\d+)/.exec(line)?.[1] || 100))), [level] = levels;
  const server = /^(?:(\w+)-)?gen\d/.exec(id)?.[1] || '';
  const date = Date.parse(battleDateOf(lines));
  const lifted = [
    // From ce76114c1 until dd4f69c16 even ordinary games printed the
    // disguise's level. Showdown still offers that display as a rule.
    ...(levels.size > 1 && date >= Date.UTC(2025, 0, 25, 20, 6, 40) && date < Date.UTC(2025, 0, 30, 16, 26, 55) &&
      !rules.has('illusionlevelmod') && lines.some(line => line.startsWith('|poke|') &&
        Object.values(dex.species.get(parseDetails(line.split('|')[3]).species).abilities).includes('Illusion')) ? ['illusionlevelmod'] : []),
    ...clausesThen(dex, rules, lines),
    ...(clauseFirst(lines, date) ? [toID(CLAUSE_FIRST)] : []),
    ...(flash ? [toID(SILENT_FLASH)] : []),
    ...(roundedDown(dex, lines, server, uploadtime) ? [toID(ROUNDED_DOWN)] : []),
    ...(revealedLeaving(lines, date) ? [toID(EXIT_NAME)] : []),
    ...(keptName(lines, date) && lines.some(line => line.startsWith('|poke|') &&
      shownAbilities(dex, parseDetails(line.split('|')[3]).species).includes('Illusion')) ? [toID(BENCHED_NAME)] : []),
    ...(delayedEnergy(lines) ? [toID(DELAYED_ENERGY)] : []),
    ...(secondImmunity(lines, date) ? [toID(SECOND_IMMUNITY)] : []),
    ...(earlierHint(lines, date) ? [toID(EARLY_HINT)] : []),
    ...(disguisedHint(lines, date) ? [toID(DISGUISED_HINT)] : []),
    ...(delayWasSilent(lines, date) ? [toID(SILENT_DELAY)] : []),
    ...(lastDelay(lines, date) ? [toID(LAST_DELAY)] : []),
    ...(lastEntry(lines, date) ? [toID(LAST_ENTRY)] : []),
    ...(date >= Date.UTC(2025, 2, 9) && date < Date.UTC(2025, 2, 15) &&
      lines.some(l => /^\|-activate\|[^|]+\|item: [^|]+\|\[blocked\]$/.test(l)) ? [toID(BLOCKED_ITEM)] : []),
    ...(chargeWasSilent(lines, date) ? [toID(SILENT_CHARGE)] : []),
    ...(guardWasSilent(lines, date) ? [toID(SILENT_GUARD)] : []),
    ...(sharedFirst(dex, lines, server, id) ? [toID(SHARE_FIRST)] : []),
    ...[...new Set(lengthened(dex, lines).values())].filter(id => rules.isBanned(`item:${id}`)).map(id => `+item:${id}`),
    ...(clawed(dex, rules, lines, formatid) ? ['+item:quickclaw'] : []),
    ...(!rules.has('teampreview') && lines.some(line => /^\|teampreview(?:\||$)/.test(line)) ? ['teampreview'] : []),
    ...(size > rules.maxTeamSize ? [`maxteamsize=${size}`] : []),
    ...(picked && picked !== rules.pickedTeamSize ? [`pickedteamsize=${picked}`] : []),
    ...(levels.size === 1 && level < rules.maxLevel && !rules.adjustLevel && !rules.adjustLevelDown ? [`adjustlevel=${level}`] : []),
  ];
  if (lifted.length) formatid += `@@@${lifted.join()}`;
  for (const side of ['p1', 'p2']) {
    for (;;) {
      let conflict, boxes = [], sets = [];
      try { ({ boxes, sets } = setsFromLog(lines, side, formatid, { standIn: true })); } catch (e) { conflict = e.conflict; }
      // Before 5e2fb9b0a a shown move could go with either hidden
      // ability. A successful guess with one can still lose the other.
      if (date < Date.UTC(2025, 7, 11, 20, 11) && rules.has('accuracytrapclause') && !formatid.includes('!accuracytrapclause')) {
        const validator = TeamValidator.get(formatid);
        const clause = dex.formats.get('accuracytrapclause').onValidateSet;
        if (sets.some(set => set.boxes.ability === 'assumed' && set.boxes.shownMoves?.length &&
          shownAbilities(dex, set.species).some(ability => clause.call(validator,
            { ...set, ability, moves: set.boxes.shownMoves }, validator.format, {}, {})?.length))) {
          conflict = { rule: '!accuracytrapclause' };
        }
      }
      // One chosen under a possible Illusion is refused to neither of the two that can have chosen it.
      const chosen = boxes.flatMap(box => box.assumedMoves || []).map(move => `move:${toID(move)}`).find(id => rules.isBanned(id) && !formatid.includes(`+${id}`));
      const rule = chosen ? `+${chosen}` : conflict && (conflict.rule || (conflict.move ? `+move:${toID(conflict.move)}` : `+pokemon:${toID(conflict.species)}`));
      // refused even with its ban lifted: something else is wrong with it
      if (!rule || rule.split(',').every(one => formatid.split(/@@@|,/).includes(one))) break;
      formatid += (formatid.includes('@@@') ? ',' : '@@@') + rule;
    }
  }
  return eventIVsWhenPlayed(formatid, date, lines);
}

/** The `|player|pN|name|...` names, in slot order. */
function playersFromLog(lines) {
  const names = [];
  for (const line of lines) {
    const parts = line.split('|');
    if (parts[1] !== 'player') continue;
    const slot = parts[2];
    if (!/^p[12]$/.test(slot)) continue;
    // first wins: a later line is a rename or an avatar update
    if (!names[Number(slot[1]) - 1]) names[Number(slot[1]) - 1] = parts[3];
  }
  return names;
}

/**
 * One `|showteam|pN|<packed>` line into its packed sets.
 *
 * The packed format is `name|species|item|ability|moves|nature|evs|gender|ivs|
 * shiny|level|misc`, sets joined by `]`. Open Team Sheets blanks the `evs`
 * field, which is exactly the information a sheet is supposed to withhold.
 */
export function parseShowteam(line) {
  const packed = line.split('|').slice(3).join('|');
  return packed.split(']').filter(Boolean).map((set) => {
    const f = set.split('|');
    return {
      name: f[0] || '',
      species: f[1] || f[0] || '',
      item: f[2] || '',
      ability: f[3] || '',
      moves: (f[4] || '').split(',').filter(Boolean),
      nature: f[5] || '',
      evs: f[6] || '',
      gender: f[7] || '',
      level: f[10] || '',
    };
  });
}

/** The team sheets in a log, by side, or null where a side revealed none. */
export function sheetsFromLog(lines) {
  const sheets = [null, null];
  for (const line of lines) {
    if (!line.startsWith('|showteam|')) continue;
    const slot = line.split('|')[2];
    if (/^p[12]$/.test(slot)) sheets[Number(slot[1]) - 1] = parseShowteam(line);
  }
  return sheets;
}

/**
 * Which game of which best-of set a replay is, read off what the server writes
 * into every game of a set (`server/room-battle-bestof.ts`): a `|uhtml|bestof|`
 * heading with the game's number and a link to the set's own room, and, once
 * the next game has started, a `|uhtml|next|` link to that game's room. The
 * server starts every game of a set from the options each player challenged
 * with, team included (`BestOfGame.getOptions`), so the games of one set share
 * every Stat Point.
 *
 * A room gains or loses a `-<password>pw` suffix when its privacy changes
 * (`server/rooms.ts`), and the heading is written again with the new link, so
 * the last heading is read and the set is named without the suffix: by its
 * format and battle number, which the server counts once for every battle and
 * set it starts. A replay from another server carries that server's prefix on
 * its id, and the set takes the same prefix.
 *
 * `sheets` are the two `|showteam|` lines as printed, so two games can be
 * checked to be one team (`sameSheet`) rather than taken to be.
 *
 * @param replayId  the replay's id on replay.pokemonshowdown.com, when known
 * @returns `{ set, game, of, replay, next, sheets }` - `replay` the game's own
 *          id and `next` the next game's, password and all - or null for a game
 *          that names no set, or whose replay id does not fit the set's format
 */
export function bestOfFromLog(lines, replayId = null) {
  let heading = '';
  let next = '';
  const sheets = [null, null];
  for (const line of lines) {
    const link = /^\|uhtml(?:change)?\|(bestof|next)\|(.*)$/.exec(line);
    if (link && link[1] === 'bestof') heading = link[2];
    else if (link) next = link[2];
    const sheet = /^\|showteam\|p([12])\|(.*)$/.exec(line);
    if (sheet) sheets[Number(sheet[1]) - 1] = sheet[2];
  }
  const set = /<strong>Game (\d+)<\/strong> of <a href="\/game-bestof(\d+)-([a-z0-9]+)-(\d+)(?:-[a-z0-9]+pw)?">/.exec(heading);
  if (!set) return null;
  const [, game, of, format, number] = set;
  let server = '';
  let replay = null;
  if (replayId) {
    const own = new RegExp(`^([a-z0-9]+-)?(${format}-\\d+)(?:-[a-z0-9]+pw)?$`).exec(String(replayId));
    if (!own) return null;
    server = own[1] || '';
    replay = `${server}${own[2]}`;
  }
  const after = /<a href="\/battle-([a-z0-9]+-\d+(?:-[a-z0-9]+pw)?)">/.exec(next);
  return {
    set: `${server}game-bestof${of}-${format}-${number}`,
    game: Number(game),
    of: Number(of),
    replay,
    next: after ? `${server}${after[1]}` : null,
    sheets,
  };
}

/**
 * Whether two `|showteam|` sheets are one team: alike set for set, in order, in
 * every field but gender, which a Champions game rolls afresh each time.
 */
export function sameSheet(a, b) {
  if (!a || !b) return false;
  const plain = sheet => sheet.split(']').map(set => set.split('|').map((f, i) => (i === 7 ? '' : f)).join('|'));
  const x = plain(a);
  const y = plain(b);
  return x.length === y.length && x.every((set, i) => set === y[i]);
}

export const sameSpecies = (a, b) => toID(a) === toID(b) ||
  // a sheet names the base forme; a mega evolves into its own species
  toID(a).startsWith(toID(b)) || toID(b).startsWith(toID(a));

/**
 * Check a supplied team against the sheet the replay published.
 *
 * The sheet cannot confirm stat points - that is the whole point of this step -
 * but it pins everything else, so a team from the wrong game is caught here
 * rather than blamed on the reconstruction ten turns later.
 */
export function crossCheckSheet(sheet, packedTeam) {
  if (!sheet) return [];
  const mine = Teams.unpack(packedTeam);
  const problems = [];
  if (mine.length !== sheet.length) {
    problems.push(`sheet lists ${sheet.length} Pokemon, supplied team has ${mine.length}`);
    return problems;
  }
  for (const [i, want] of sheet.entries()) {
    const got = mine[i];
    const at = `slot ${i + 1} (${want.species || want.name})`;
    if (!sameSpecies(got.species || got.name, want.species || want.name)) {
      problems.push(`${at}: sheet says ${want.species || want.name}, supplied team has ${got.species || got.name}`);
      continue; // every other field is meaningless once the species disagrees
    }
    if (want.item && toID(got.item) !== toID(want.item)) {
      problems.push(`${at}: item ${got.item || '(none)'} != sheet ${want.item}`);
    }
    if (want.ability && toID(got.ability) !== toID(want.ability)) {
      problems.push(`${at}: ability ${got.ability || '(none)'} != sheet ${want.ability}`);
    }
    if (want.nature && toID(got.nature) !== toID(want.nature)) {
      problems.push(`${at}: nature ${got.nature || '(none)'} != sheet ${want.nature}`);
    }
    const wantMoves = want.moves.map(toID).sort();
    const gotMoves = (got.moves || []).map(toID).sort();
    if (wantMoves.length && wantMoves.join(',') !== gotMoves.join(',')) {
      problems.push(`${at}: moves ${gotMoves.join('/')} != sheet ${wantMoves.join('/')}`);
    }
  }
  return problems;
}

/**
 * The first exact max HP shown on entry, by ident. A later switch after a
 * forme change can have a different maximum. A replacement can also name
 * the real owner of the HP displayed on a disguised entrance.
 */
export function maxHpFromLog(lines) {
  const found = new Map();
  const entered = new Set();
  for (const line of unmaskIllusion(lines).lines) {
    const parts = line.split('|');
    if (!['switch', 'drag', 'replace'].includes(parts[1])) continue;
    const hp = (parts[4] || '').trim().split(' ')[0];
    const max = Number(hp.split('/')[1]);
    if (!max) continue;
    const name = (parts[2] || '').split(': ').slice(1).join(': ');
    const side = (parts[2] || '').slice(0, 2);
    const key = `${side} ${name}`;
    if (!name || entered.has(key)) continue;
    entered.add(key);
    if (max !== 100) found.set(key, max); // indistinguishable from a percentage
  }
  return found;
}

/**
 * The view a replay was saved from. HP is exact for whoever saved it and a percentage
 * for the other one, so a side whose HP the log states outright is the one that saw it.
 * One that the server published states neither side's (0), but until November 2023 it
 * did both (-1).
 */
export function channelOf(lines) {
  const exact = new Set([...maxHpFromLog(lines).keys()].map(key => key.slice(0, 2)));
  return exact.size === 2 ? -1 : exact.has('p1') ? 1 : exact.has('p2') ? 2 : 0;
}

/**
 * `>player pN {...}` payloads out of an input log, in slot order.
 *
 * A recording produced by branching carries more than one line per slot: the
 * first sets the team, and a later one updates only the avatar when a browser
 * window takes the slot. Only the line that carries the team is the team.
 */
export function playerOptionsFromInputLog(lines) {
  const bySlot = [];
  for (const line of lines) {
    const m = /^>player (p[12]) /.exec(line);
    if (!m) continue;
    const at = Number(m[1][1]) - 1;
    const options = JSON.parse(line.slice(line.indexOf('{')));
    if (!bySlot[at] || (!bySlot[at].team && options.team)) bySlot[at] = options;
  }
  return bySlot;
}

/**
 * Make the supplied sets name the species the sheet names.
 *
 * A team export may declare a mega forme directly - `Blastoise-Mega @
 * Blastoisinite` - and the server's validator quietly rewrites that to the base
 * forme, because a mega is reached in battle through the item and a `mega`
 * choice. `Teams.import` does no such thing, so an unvalidated team enters the
 * battle already mega-evolved: `|poke|` disagrees, and worse, `canMegaEvo` is
 * false and the mega evolution in the log can never be reproduced.
 *
 * The sheet states what the game actually used, so it wins.
 */
export function alignSpeciesToSheet(packedTeam, sheet) {
  if (!sheet) return packedTeam;
  const sets = Teams.unpack(packedTeam);
  if (!sets || sets.length !== sheet.length) return packedTeam;
  for (const [i, set] of sets.entries()) {
    const want = sheet[i].species || sheet[i].name;
    if (!want || toID(want) === toID(set.species || set.name)) continue;
    set.species = want;
    set.name = want;
  }
  return Teams.pack(sets);
}

/**
 * A published team sheet as set objects with no Stat Points - everything Open
 * Team Sheets reveal, and the starting point for inferring the rest.
 */
export function setsFromSheet(sheet) {
  return sheet.map(row => ({
    name: row.name || row.species,
    species: row.species || row.name,
    item: row.item,
    ability: row.ability,
    moves: row.moves,
    nature: row.nature || 'Serious',
    gender: row.gender,
    level: Number(row.level) || 50,
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  }));
}

const identOf = (field) => {
  const m = /^(p[1-4])[a-d]?: (.+)$/.exec(String(field || ''));
  return m ? { side: m[1], name: m[2], slot: field.slice(0, 3) } : null;
};

/** `Charizard, L50, M, shiny` -> `{ species, level, gender, shiny }`. */
function parseDetails(details) {
  const [species, ...rest] = String(details || '').split(', ');
  const level = Number((rest.find(r => /^L\d+$/.test(r)) || 'L100').slice(1));
  const gender = rest.find(r => r === 'M' || r === 'F') || '';
  return { species, level, gender, shiny: rest.includes('shiny') };
}

// Entrances need not follow preview order, even among teammates
// of one species. Prefer matching details before falling back to
// the family for a hidden or changed forme.
function previewMember(dex, mons, details) {
  const base = species => toID(dex.species.get(species).baseSpecies || species);
  const family = base(details.species);
  const options = mons.filter(m => !m.name && base(m.species.replace(/-\*$/, '')) === family);
  return options.find(m => m.species === details.species && m.gender === details.gender && m.level === details.level) ||
    options.find(m => m.gender === details.gender && m.level === details.level) || options[0];
}

/**
 * The move a set read off the log is given when its Pokemon never used one: a
 * Pokemon with no move can only Struggle, and a Struggler can neither Mega
 * Evolve nor choose a target, so its every choice would draw a random one.
 * The stand-in is a move its species learns that changes nothing a choice
 * that never ran could show: priority 0 like Struggle, aimed at one chosen
 * Pokemon so no target is drawn, and damaging and not sound-, heal-, charge- or
 * Gravity-bound so Taunt, Throat Chop, Heal Block and Gravity leave it usable.
 */
function standInMove(dex, species, formatid) {
  for (const id of [species.id, toID(species.baseSpecies)]) {
    const pool = [...(replayMovePool(dex, formatid, id) || [])].sort();
    const valid = pool.map(m => dex.moves.get(m)).filter(m => m.exists && !m.isNonstandard);
    const move = valid.find(m => m.category !== 'Status'
      && m.priority === 0 && m.target === 'normal' && !m.selfSwitch && !m.onDisableMove
      && !['sound', 'heal', 'charge', 'recharge', 'gravity'].some(f => m.flags[f]))
      || (valid.length === 1 ? valid[0] : null);
    if (move) return move.name;
  }
  return null;
}

/** A move that may fill a slot the log left empty: no drawn target, no self-switch, and not bound the way the priority-0 stand-in refuses. */
function standInCandidate(move) {
  return move.exists && !move.isNonstandard
    && !['randomNormal', 'scripted'].includes(move.target) && !move.selfSwitch
    && !['sound', 'heal', 'charge', 'recharge', 'gravity'].some(f => move.flags[f]);
}

/**
 * What an `onModifyPriority` hook reads, taken from its source. A token that is
 * not a parameter, a move field, or one of the battle facts below is returned
 * in `unclassified`: the stand-in does not guess a priority it could not vary.
 * `hp` is full versus not, `grounded` is Iron Ball versus Air Balloon,
 * `terrains` and `weather` are the string literals the hook passes to
 * `isTerrain` / `isWeather`.
 */
export function classifyPriorityHook(fn) {
  const src = Function.prototype.toString.call(fn);
  const facts = { hp: false, grounded: false, terrains: [], weather: [], unclassified: [] };
  for (const match of src.matchAll(/isTerrain\(\s*(['"])([^'"]+)\1/g)) facts.terrains.push(toID(match[2]));
  for (const match of src.matchAll(/isWeather\(\s*(['"])([^'"]+)\1/g)) facts.weather.push(toID(match[2]));
  const stripped = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ')
    .replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`/g, ' ');
  if (/isTerrain\s*\(/.test(stripped) && !facts.terrains.length) facts.unclassified.push('isTerrain');
  if (/isWeather\s*\(/.test(stripped) && !facts.weather.length) facts.unclassified.push('isWeather');
  if (/\.hp\b/.test(stripped) || /\.maxhp\b/.test(stripped)) facts.hp = true;
  if (/isGrounded\s*\(/.test(stripped)) facts.grounded = true;
  const allowed = new Set([
    'onModifyPriority', 'priority', 'pokemon', 'source', 'target', 'move', 'if', 'else', 'return',
    'true', 'false', 'null', 'undefined', 'this', 'let', 'const', 'var', 'function', 'of', 'in',
    'new', 'typeof', 'instanceof', 'type', 'category', 'flags', 'hp', 'maxhp', 'field', 'isTerrain',
    'isGrounded', 'isWeather', 'effectiveWeather', 'pranksterBoosted',
  ]);
  for (const id of stripped.match(/[A-Za-z_$][\w$]*/g) || []) {
    if (!allowed.has(id) && !facts.unclassified.includes(id)) facts.unclassified.push(id);
  }
  return facts;
}

const PRIORITY_TABLES = [
  ['Ability', 'Abilities'],
  ['Move', 'Moves'],
  ['Item', 'Items'],
  ['Condition', 'Conditions'],
];

/** Every `onModifyPriority` in the dex, and why one cannot be evaluated. Empty when each ability and move hook is classified and nothing else carries one. */
export function priorityHookFailures(dex) {
  const failures = [];
  for (const [kind, table] of PRIORITY_TABLES) {
    for (const effect of Object.values(dex.data[table] || {})) {
      if (!effect || typeof effect.onModifyPriority !== 'function') continue;
      const name = effect.name || effect.id;
      if (kind !== 'Ability' && kind !== 'Move') {
        failures.push(`${kind} ${name} has onModifyPriority, which stand-ins do not apply`);
      }
      const facts = classifyPriorityHook(effect.onModifyPriority);
      if (facts.unclassified.length) {
        failures.push(`${kind} ${name} onModifyPriority reads ${facts.unclassified.join(', ')}`);
      }
    }
  }
  return failures;
}

const priorityHookOk = new WeakSet();

function assertPriorityHooksClassified(dex) {
  if (priorityHookOk.has(dex)) return;
  const failures = priorityHookFailures(dex);
  if (failures.length) throw new Error(`stand-in priority cannot evaluate ${failures.join('; ')}`);
  priorityHookOk.add(dex);
}

/** Highest positive priority first, then the most negative. The priority-0 stand-in is placed on its own, ahead of this order. */
function priorityRank(priority) {
  return (priority > 0 ? 1e6 : 0) + Math.abs(priority);
}

function damagingStandIn(move) {
  return move.category !== 'Status' && move.target === 'normal';
}

/** The movepool the extra stand-ins are drawn from: the species' own when it has a non-zero priority, otherwise its base forme, priority 0 included so a hook can lift one. */
function standInPool(dex, species, formatid) {
  const load = (id) => [...(replayMovePool(dex, formatid, id) || [])].sort()
    .map(m => dex.moves.get(m)).filter(standInCandidate);
  for (const id of [species.id, toID(species.baseSpecies)]) {
    const pool = load(id);
    if (pool.some(m => m.priority !== 0)) return pool;
  }
  for (const id of [species.id, toID(species.baseSpecies)]) {
    const pool = load(id);
    if (pool.length) return pool;
  }
  return [];
}

/** Abilities whose `onModifyPriority` can apply: the species' own, and a forme's when the base lacks it (Mega Banette's Prankster). */
function priorityAbilities(dex, species) {
  const out = [];
  const seen = new Set();
  const add = (name, hookedOnly) => {
    const ability = dex.abilities.get(name);
    if (!ability?.exists || seen.has(ability.id)) return;
    if (hookedOnly && typeof ability.onModifyPriority !== 'function') return;
    seen.add(ability.id);
    out.push(ability);
  };
  for (const name of Object.values(species.abilities || {})) add(name, false);
  for (const forme of species.otherFormes || []) {
    const formeSpecies = dex.species.get(forme);
    if (!formeSpecies?.exists || formeSpecies.isNonstandard) continue;
    for (const name of Object.values(formeSpecies.abilities || {})) add(name, true);
  }
  return out;
}

function hookFactsFor(abilities, moves) {
  const facts = { hp: false, grounded: false, terrains: [], weather: [] };
  const hooks = [
    ...abilities.filter(a => typeof a.onModifyPriority === 'function'),
    ...moves.filter(m => typeof m.onModifyPriority === 'function'),
  ];
  for (const effect of hooks) {
    const read = classifyPriorityHook(effect.onModifyPriority);
    facts.hp = facts.hp || read.hp;
    facts.grounded = facts.grounded || read.grounded;
    for (const terrain of read.terrains) if (!facts.terrains.includes(terrain)) facts.terrains.push(terrain);
    for (const weather of read.weather) if (!facts.weather.includes(weather)) facts.weather.push(weather);
  }
  return { facts, hooked: hooks.length > 0 };
}

function hookWorlds(facts) {
  const terrains = facts.terrains.length ? ['', ...facts.terrains] : [''];
  const grounds = facts.grounded ? ['grounded', 'ungrounded'] : [''];
  const hps = facts.hp ? ['full', 'hurt'] : ['full'];
  const weathers = facts.weather.length ? ['', ...facts.weather] : [''];
  const worlds = [];
  for (const terrain of terrains) {
    for (const ground of grounds) {
      for (const hp of hps) {
        for (const weather of weathers) worlds.push({ terrain, ground, hp, weather });
      }
    }
  }
  return worlds;
}

/** The priority `runEvent('ModifyPriority')` gives this active Pokemon. The same call the queue makes, with no choice played. */
function readHookPriority(battle, pokemon, move) {
  const active = battle.dex.getActiveMove(move);
  let priority = move.priority;
  const logged = battle.log.length;
  try {
    priority = battle.singleEvent('ModifyPriority', active, null, pokemon, null, null, priority);
    priority = battle.runEvent('ModifyPriority', pokemon, null, active, priority);
    return priority;
  } finally {
    battle.log.length = logged;
  }
}

function applyHookWorld(battle, pokemon, world) {
  battle.field.terrain = world.terrain || '';
  battle.field.weather = world.weather || '';
  pokemon.item = world.ground === 'grounded' ? 'ironball' : world.ground === 'ungrounded' ? 'airballoon' : '';
  pokemon.hp = world.hp === 'hurt' ? Math.max(1, pokemon.maxhp - 1) : pokemon.maxhp;
}

/**
 * A started battle with `species` active, so an ability hook is visible to
 * `runEvent` (it ignores a benched Pokemon). Team preview is played when the
 * format asks for it; otherwise the Pokemon is placed active, which is the
 * gate the simulator uses. Fillers have no priority hook and no entry effect.
 */
function priorityProbe(formatid, species, foeMoves = ['Splash']) {
  const fillers = ['Snorlax', 'Magikarp', 'Caterpie', 'Wobbuffet']
    .filter(name => toID(name) !== species.id).slice(0, 3);
  const member = (name, ability, moves = ['Splash']) => ({ name, species: name, ability, moves, level: 50 });
  const own = Object.values(species.abilities || {})[0] || 'Illuminate';
  const pack = (lead) => Teams.pack([lead, ...fillers.map(name => member(name, 'Illuminate'))]);
  const battle = new Battle({
    formatid,
    p1: { name: 'P1', team: pack(member(species.name, own)) },
    p2: { name: 'P2', team: pack(member('Snorlax', 'Immunity', foeMoves)) },
  });
  try {
    if (battle.requestState === 'teampreview') {
      for (const side of battle.sides) {
        const order = side.activeRequest.side.pokemon.slice(0, side.pickedTeamSize()).map((_, i) => i + 1);
        battle.choose(side.id, `team ${order.join(', ')}`);
      }
    }
  } catch {
    // A forme the preview rejects is still asked below.
  }
  const pokemon = battle.p1.pokemon[0];
  if (!pokemon.isActive) {
    battle.p1.active[0] = pokemon;
    pokemon.isActive = true;
    pokemon.position = 0;
  }
  return { battle, pokemon };
}

const priorityTables = new WeakMap();

/**
 * For each move, the priorities the simulator returns under every ability the
 * species can have and every world its hooks read, and which one in each (`at`). No battle is built when
 * nothing in that set has `onModifyPriority`: the printed priority is the answer.
 * The table is kept per dex and species; a later call measures only moves it lacks.
 */
function standInPriorities(dex, species, formatid, moves) {
  assertPriorityHooksClassified(dex);
  let bySpecies = priorityTables.get(dex);
  if (!bySpecies) priorityTables.set(dex, bySpecies = new Map());
  let table = bySpecies.get(species.id);
  if (!table) bySpecies.set(species.id, table = new Map());
  const pending = [];
  for (const move of moves) {
    if (move?.exists && !table.has(move.id)) pending.push(move);
  }
  if (!pending.length) return table;
  const abilities = priorityAbilities(dex, species);
  const { facts, hooked } = hookFactsFor(abilities, [...standInPool(dex, species, formatid), ...pending]);
  if (!hooked) {
    for (const move of pending) table.set(move.id, { prios: [move.priority], hits: new Map([[move.priority, 1]]) });
    return table;
  }
  const worlds = hookWorlds(facts);
  const { battle, pokemon } = priorityProbe(formatid, species);
  try {
    for (const move of pending) {
      const hits = new Map();
      const at = new Map();
      for (const ability of abilities) {
        pokemon.ability = ability.id;
        pokemon.abilityState = battle.initEffectState({ id: ability.id, target: pokemon });
        for (const world of worlds) {
          applyHookWorld(battle, pokemon, world);
          const priority = readHookPriority(battle, pokemon, move);
          hits.set(priority, (hits.get(priority) || 0) + 1);
          at.set([ability.id, world.terrain, world.ground, world.hp, world.weather].join('|'), priority);
        }
      }
      table.set(move.id, { prios: [...hits.keys()], hits, at });
    }
  } finally {
    battle.destroy();
  }
  return table;
}

/**
 * A move the condition `effect` (as a `cant` line prints it) refuses, when no
 * shown move is one. The condition is put on the Pokemon and the simulator's
 * `BeforeMove` decides, for each move the species can learn that may fill a
 * slot, under each outcome of the chances it takes (a freeze thaws one time
 * in five). A status is set as a status and any other condition started as
 * a volatile; an effect that is neither (an ability) refuses nothing here.
 * A condition that refuses every move (a flinch) needs none. Priority 0
 * first, then a damaging move aimed at one Pokemon, then by name.
 */
function refusedStandIn(dex, species, formatid, effect, shown) {
  const condition = dex.conditions.get(effect.replace(/^move: /, ''));
  if (!condition?.exists) return null;
  const isStatus = condition.effectType === 'Status';
  if (!isStatus && condition.effectType !== 'Condition') return null;
  let learnable = [];
  for (const id of [species.id, toID(species.baseSpecies)]) {
    learnable = [...(replayMovePool(dex, formatid, id) || [])].sort().map(m => dex.moves.get(m))
      .filter(m => m.exists && !m.isNonstandard && !['randomNormal', 'scripted'].includes(m.target)
        && !m.selfSwitch && !m.flags.charge && !m.flags.recharge);
    if (learnable.length) break;
  }
  const { battle, pokemon } = priorityProbe(formatid, species);
  try {
    const target = battle.p2.active[0];
    const clear = () => (isStatus ? pokemon.setStatus('') : pokemon.removeVolatile(condition.id));
    const refusesUnder = (move, outcome) => {
      const logged = battle.log.length;
      const chance = battle.randomChance;
      try {
        clear();
        if (!(isStatus ? pokemon.setStatus(condition.id, pokemon, null, true) : pokemon.addVolatile(condition.id, pokemon))) return false;
        battle.randomChance = () => outcome;
        const went = battle.runEvent('BeforeMove', pokemon, target, battle.dex.getActiveMove(move));
        return went === false && battle.log.slice(logged).some(line => line === `|cant|${pokemon}|${effect}`);
      } finally {
        battle.randomChance = chance;
        clear();
        battle.log.length = logged;
      }
    };
    const refuses = (move) => refusesUnder(move, false) || refusesUnder(move, true);
    if (shown.some(refuses)) return null;
    const refused = learnable.filter(refuses);
    if (refused.length === learnable.length) return null;
    return refused.sort((a, b) => Math.abs(a.priority) - Math.abs(b.priority)
      || Number(damagingStandIn(b)) - Number(damagingStandIn(a)))[0] || null;
  } finally {
    battle.destroy();
  }
}

/** A move that this one can learn and use asleep: rather Sleep Talk than Snore. */
function asleepMove(dex, species, formatid) {
  const pools = [species.id, toID(species.baseSpecies)].map(id => [...(replayMovePool(dex, formatid, id) || [])]);
  return (pools.find(pool => pool.length) || []).map(m => dex.moves.get(m)).filter(m => m.sleepUsable)
    .sort((a, b) => (b.category === 'Status') - (a.category === 'Status'))[0];
}

/**
 * What an ally can have chosen for `moveName` to wait for it (`|-waiting|`, the
 * pledges): the moves the simulator's hook looks for, of those the ally can learn.
 */
function awaitedMoves(dex, formatid, moveName, species) {
  const hook = String(dex.moves.get(moveName).onPrepareHit || '');
  if (!/['"]-waiting['"]/.test(hook)) return [];
  return [...replayMovePool(dex, formatid, dex.species.get(species).id) || []].map(m => dex.moves.get(m))
    .filter(move => new RegExp(`['"]${move.id}['"]`).test(hook));
}

const holderMoveTests = new Map();

/**
 * Whether the condition `effect` (as a `cant` line prints it), started on a
 * foe, refused `move` only because that foe knows the move too. The simulator
 * decides: the foe takes the condition once with the move and once without,
 * and `BeforeMove` is run for the move against it.
 */
function refusalNeedsHolderMove(dex, formatid, effect, moveName) {
  const condition = dex.conditions.get(effect.replace(/^move: /, ''));
  const move = dex.moves.get(moveName);
  if (!condition?.exists || !move.exists) return false;
  const key = `${formatid}|${effect}|${move.id}`;
  if (holderMoveTests.has(key)) return holderMoveTests.get(key);
  const refused = (foeMoves) => {
    const { battle, pokemon } = priorityProbe(formatid, dex.species.get('Wobbuffet'), foeMoves);
    try {
      const holder = battle.p2.active[0];
      if (!holder || !holder.addVolatile(condition.id, holder)) return false;
      const logged = battle.log.length;
      const went = battle.runEvent('BeforeMove', pokemon, holder, battle.dex.getActiveMove(move));
      return went === false && battle.log.slice(logged).includes(`|cant|${pokemon}|${effect}|${move.name}`);
    } finally {
      battle.destroy();
    }
  };
  const needs = refused(['Splash', move.name]) && !refused(['Splash']);
  holderMoveTests.set(key, needs);
  return needs;
}

// A called move can be refused before its move line (and [from] tag).
// In that case the same user's caller immediately precedes the refusal.
function callerBeforeRefusal(dex, previous, who) {
  const p = previous?.split('|');
  if (p?.[1] === 'move' && p[2] === who && dex.moves.get(p[3]).callsMove) return p[3];
}

// A refused release loses its [from] tag. The preparation still
// identifies a move called on the previous turn.
function calledRelease(dex, lines, i, parts) {
  const [, , who, name, target] = parts;
  if (target || !parts.includes('[still]') || !dex.moves.get(name).flags?.charge) return false;
  let previous = false, prepared = false;
  for (let j = i - 1; j >= 0; j--) {
    const [, kind, actor, move] = lines[j].split('|');
    if (kind === 'turn') {
      if (previous) break;
      previous = true;
    }
    if (actor !== who) continue;
    if (kind === '-prepare' && move === name) prepared = true;
    if (kind === 'move') return previous && prepared && move === name && /\|\[from\] ?move: /.test(lines[j]);
    if (kind === 'switch' || kind === 'drag' || kind === 'faint') break;
  }
  return false;
}

const callerMoveTests = new Map();

// Try the caller with and without the move in its user's slots, or
// with and without that action in the target's queue. Every random
// pick takes the move when offered.
function callerNeedsMove(dex, formatid, callerName, moveName, queued = false) {
  const caller = dex.moves.get(callerName);
  const move = dex.moves.get(moveName);
  if (!caller.exists || !move.exists || queued && (!caller.callsMove || !caller.onTryHit)) return false;
  const key = `${formatid}|${caller.id}|${move.id}|${queued}`;
  if (callerMoveTests.has(key)) return callerMoveTests.get(key);
  const calls = present => {
    const moves = queued ? [caller.name] : [caller.name, present ? move.name : 'Splash'];
    const { battle } = priorityProbe(formatid, dex.species.get('Wobbuffet'), moves);
    try {
      const user = battle.p2.active[0];
      if (!user) return false;
      const active = battle.dex.getActiveMove(caller);
      const target = battle.getRandomTarget(user, active);
      if (queued && present) battle.queue.addChoice({ choice: 'move', pokemon: target, moveid: move.id });
      battle.sample = items => items.find(item => toID(item?.id ?? item) === move.id) ?? items[0];
      // A called move can faint its user, dropping the active slot
      // from its name before the callback returns.
      const logged = battle.log.length, prefix = `|move|${user}|${move.name}|`;
      battle.singleEvent(queued ? 'TryHit' : 'Hit', active, {}, target, user, active);
      return battle.log.slice(logged).some(line => line.startsWith(prefix)
        && line.includes(`|[from] move: ${caller.name}`));
    } catch {
      return false;
    } finally {
      battle.destroy();
    }
  };
  const needs = calls(true) && !calls(false);
  callerMoveTests.set(key, needs);
  return needs;
}

const slotWrites = new Map();

// A move line can name a slot the player acquired during the battle.
// Ask the caller's own callback to reproduce the announcement and
// inspect both slot arrays. The printed effect can differ from the
// caller, even when the recipient and the acquired move are explicit.
function acquiredMove(dex, formatid, used, parts) {
  const [, kind, , effect, name] = parts;
  if (!used || !name || (kind !== '-activate' && kind !== '-start')) return;
  const caller = dex.moves.get(used), move = dex.moves.get(name);
  if (typeof caller.onHit !== 'function' || !move.exists || caller.id === move.id) return;
  const key = [formatid, caller.id, kind, effect, name].join('|');
  if (slotWrites.has(key)) return slotWrites.get(key);
  const { battle, pokemon } = priorityProbe(formatid, dex.species.get('Wobbuffet'), [caller.name]);
  let result;
  try {
    const user = battle.p2.active[0];
    const active = battle.dex.getActiveMove(caller);
    pokemon.lastMove = battle.dex.getActiveMove(move);
    const start = battle.log.length;
    battle.singleEvent('Hit', active, {}, pokemon, user, active);
    if (user.moveSlots[0]?.id === move.id &&
        battle.log.slice(start).includes(`|${kind}|${user}|${effect}|${name}`)) {
      result = { id: move.id, permanent: user.baseMoveSlots[0]?.id === move.id };
    }
  } catch {
    // A probe that cannot reproduce the line supplies no replacement.
  } finally { battle.destroy(); }
  slotWrites.set(key, result);
  return result;
}

/**
 * At most `count` stand-ins for choices that never ran. The priority-0 one
 * comes first unless a move already shown takes priority 0 in every world
 * (an ability and the facts its hooks read). Then one move
 * per other priority the species can choose at, highest first and then the
 * lowest, so a Pokemon shown unable to move before or after a move of another
 * priority can still be rebuilt.
 *
 * `shown` moves are skipped, and every priority the simulator gives them is
 * already covered in the worlds where they take it, so a bracket the log
 * already played does not take a slot and the next bracket fills it. A
 * bracket a shown move takes only in some worlds is still open in the rest:
 * Grassy Glide shown leaves priority 0 open in Grassy Terrain. The walk
 * continues until `count` slots are filled or no uncovered bracket remains.
 *
 * A priority an `onModifyPriority` hook adds (the ability's, or the move's)
 * is asked of a real battle, under the HP, terrain, weather and grounding
 * that hook reads, for each ability the species or a forme of it can have.
 * It takes a slot when it outranks the lowest bracket still uncovered. The
 * move that reaches it in the most worlds still open is kept, a damaging one
 * aimed at one Pokemon ahead of a status move when they tie. A hook that only
 * changes a move these filters reject adds nothing: the move stays out.
 * One that can disable itself may: the priority-0 one stays to choose.
 */
function standInMoves(dex, species, count, formatid, shown = [], refusedBy = []) {
  if (!(count > 0)) return [];
  const shownIds = new Set(shown.map(m => toID(m)));
  const pool = standInPool(dex, species, formatid);
  const shownMoves = shown.map(name => dex.moves.get(name)).filter(move => move.exists);
  const table = standInPriorities(dex, species, formatid, [...pool, ...shownMoves]);
  // A bracket is covered in a world when a held move takes that priority there.
  const worlds = [...new Set([...table.values()].flatMap(info => (info.at ? [...info.at.keys()] : [])))];
  if (!worlds.length) worlds.push('');
  const reach = (move, priority) => {
    const info = table.get(move.id);
    const prios = info?.prios || [move.priority];
    if (!info?.at) return prios.includes(priority) ? worlds : [];
    return worlds.filter(w => (info.at.has(w) ? info.at.get(w) === priority : prios.includes(priority)));
  };
  const covered = new Map();
  const cover = (move) => {
    for (const priority of table.get(move.id)?.prios || [move.priority]) {
      if (!covered.has(priority)) covered.set(priority, new Set());
      for (const w of reach(move, priority)) covered.get(priority).add(w);
    }
  };
  const opens = (move, priority) => reach(move, priority).filter(w => !covered.get(priority)?.has(w)).length;
  // One that cannot be chosen twice in a row (Gigaton Hammer) leaves its own bracket open for the turn after it.
  for (const move of shownMoves) if (!move.flags.cantusetwice) cover(move);
  const out = [];
  const picked = new Set();
  const add = (name) => {
    const id = toID(name);
    if (!name || shownIds.has(id) || picked.has(id) || out.length >= count) return false;
    const move = dex.moves.get(name);
    if (!move.exists) return false;
    out.push(move.name);
    picked.add(id);
    cover(move);
    return true;
  };
  // A choice a condition refused without naming it needs a move that
  // condition refuses. It takes a slot first and covers no bracket: on other
  // turns the Pokemon still has the moves nothing refused.
  for (const effect of refusedBy) {
    if (out.length >= count) break;
    const move = refusedStandIn(dex, species, formatid, effect, shownMoves);
    if (!move || picked.has(move.id)) continue;
    out.push(move.name);
    picked.add(move.id);
  }
  if (worlds.some(w => !covered.get(0)?.has(w))) add(standInMove(dex, species, formatid));
  while (out.length < count) {
    let best = null;
    for (const move of pool) {
      if (shownIds.has(move.id) || picked.has(move.id)) continue;
      for (const priority of table.get(move.id)?.prios || [move.priority]) {
        if (priority === 0 || !opens(move, priority)) continue;
        if (best === null || priorityRank(priority) > priorityRank(best)) best = priority;
      }
    }
    if (best === null) break;
    let pick = null;
    let score = null;
    for (const move of pool) {
      if (shownIds.has(move.id) || picked.has(move.id)) continue;
      const open = opens(move, best);
      if (!open) continue;
      const next = [open, table.get(move.id)?.hits.get(best) || 0, damagingStandIn(move) ? 1 : 0];
      const k = pick ? next.findIndex((v, j) => v !== score[j]) : -1;
      if (!pick || (k >= 0 && next[k] > score[k])) {
        pick = move;
        score = next;
      }
    }
    if (!pick || !add(pick.name)) break;
  }
  return out;
}

/**
 * Per-side Illusion sheets built from team preview and switch-in lines alone,
 * for replays with no published team sheet: populated on a side whose preview
 * has a single Pokemon capable of `Illusion` (or several for trial readings only),
 * with (`pools`) every move each can
 * have and the simulator's level-matched `[minHp, maxHp]` span for each previewed species.
 */
export function illusionSheetsFromLog(lines, formatid, poolSide = null, pools = Boolean(poolSide), several = false) {
  const dex = Dex.forFormat(formatid);
  const out = {};
  for (const side of ['p1', 'p2']) {
    if (poolSide && side !== poolSide) continue;
    const mons = [];
    for (const line of lines) {
      const p = String(line).split('|');
      if (p[1] === 'poke' && p[2] === side) mons.push({ ...parseDetails(p[3]), name: null });
    }
    if (!mons.length) continue;
    const seen = new Set();
    let exact = false;
    for (const line of lines) {
      const p = String(line).split('|');
      if (!['switch', 'drag', 'replace'].includes(p[1])) continue;
      const who = identOf(p[2]);
      if (!who || who.side !== side) continue;
      const hp = /^(\d+)\/(\d+)/.exec(String(p[4] || '').split(' ')[0]);
      if (hp && Number(hp[2]) !== 100) exact = true;
      if (seen.has(who.name)) continue;
      const d = parseDetails(p[3]);
      const mon = previewMember(dex, mons, d);
      if (!mon) continue;
      mon.name = who.name;
      if (mon.species.endsWith('-*')) mon.species = d.species;
      seen.add(who.name);
    }
    const entries = mons.map((m) => {
      const sp = dex.species.get(m.species.replace(/-\*$/, ''));
      const rawName = m.name || sp.name;
      const abilities = shownAbilities(dex, sp.name).map(toID);
      return { mon: m, sp, rawName, abilities, illusion: abilities.includes('illusion') };
    });
    const users = entries.filter(e => e.illusion).length;
    if (!users || users > 1 && !several) continue;
    // A preview wildcard can hide the Illusion user's forme. Give it
    // the union of the whole family's move pools, never guessed moves.
    const poolOf = (e) => {
      const base = dex.species.get(e.sp.baseSpecies), pool = new Set();
      const forms = e.illusion ? [base, ...(base.otherFormes || []).map(f => dex.species.get(f))]
        : formesShownAs(dex, e.sp.name);
      for (const form of forms) {
        const moves = form.exists && replayMovePool(dex, formatid, form.id);
        if (!moves?.size) return null;
        for (const move of moves) pool.add(move);
      }
      return pool.size ? pool : null;
    };
    const known = pools ? entries.map(poolOf) : [];
    if (known.length && known.every(Boolean)) entries.forEach((e, i) => { e.moves = known[i]; });
    // Without every pool a move says nothing of who used it.
    else if (poolSide) return {};
    const dummy = Teams.pack([{ name: 'Snorlax', species: 'Snorlax', ability: 'Immunity', moves: ['Splash'], level: 50 }]);
    const { cap, evs, ivCap } = trainingFor(formatid);
    const makeBattle = hpEv => new Battle({
      formatid,
      p1: {
        name: 'p1',
        team: Teams.pack(entries.map(e => ({
          name: e.rawName, species: e.sp.name, ability: Object.values(e.sp.abilities || {})[0] || '',
          moves: ['Splash'], nature: 'Serious', level: e.mon.level || 50,
          evs: { hp: hpEv, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
          ...(evs && { ivs: { hp: hpEv ? ivCap : 0 } }),
        }))),
      },
      p2: { name: 'p2', team: dummy },
    });
    const b0 = makeBattle(0);
    const highest = makeBattle(cap);
    const items = Object.values(b0.dex.data.Items);
    out[side] = {
      exact,
      members: entries.map((e, i) => ({
        name: b0.sides[0].pokemon[i].name,
        moves: e.moves || new Set(),
        abilities: new Set(e.abilities),
        canMega: items.some(it => !!it?.megaStone?.[e.sp.baseSpecies]),
        maxhp: b0.sides[0].pokemon[i].maxhp,
        hpSpan: [b0.sides[0].pokemon[i].maxhp, highest.sides[0].pokemon[i].maxhp],
        illusion: e.illusion,
      })),
    };
  }
  return out;
}

// The whole turns before this one have identified actors. Stop both teams
// together: even after a disguise switches out, its field effects, HP and
// earlier orders can still affect other Pokémon. Trust only public reveals
// (when the reader follows them) and the full legal move pools.
export function illusionEntrances(lines, formatid, side, index) {
  const unknown = { before: 0, previewOnly: false };
  const sheets = illusionSheetsFromLog(lines, formatid, side);
  const members = sheets[side]?.members;
  if (!members?.[index]?.illusion || new Set(members.map(m => m.name)).size !== members.length) return unknown;
  const name = members[index].name;
  if (lines.some(l => l.startsWith(`|swap|${side}`))) return unknown;
  const dex = Dex.forFormat(formatid);
  const family = details => dex.species.get(parseDetails(details).species.replace(/-\*$/, '')).baseSpecies;
  const roster = lines.filter(l => l.startsWith(`|poke|${side}|`));
  const families = new Map(members.map((m, i) => [m.name, family(roster[i].split('|')[3])]));
  const revealed = unmaskIllusion(lines).lines;
  const inferred = unmaskIllusion(revealed, sheets).lines;
  const stays = new Set(illusionStays(revealed, sheets).map(s => s.at));
  let before = Infinity;
  for (const { turn } of unsettledStays(revealed, sheets)) before = Math.min(before, turn);
  const pending = new Map();
  let entered = false, previewOnly = true, turn = 0;
  for (const [at, line] of lines.entries()) {
    const [, kind, where] = line.split('|');
    if (kind === 'turn') turn = Number(where);
    if (!['switch', 'drag', 'replace'].includes(kind)) continue;
    const who = identOf(where);
    if (who?.side !== side) continue;
    const slot = where.slice(0, 3);
    if (kind === 'replace') {
      if (who.name !== name || !pending.get(slot)) return unknown;
      pending.delete(slot);
      continue;
    }
    entered = true;
    if (inferred[at] !== revealed[at]) before = Math.min(before, turn);
    const [, , actor, details] = revealed[at].split('|');
    const shown = identOf(actor);
    if (!shown || !families.has(shown.name) || family(details) !== families.get(shown.name)) return unknown;
    if (shown.name === name) previewOnly = false;
    else if (!stays.has(at)) return unknown;
    pending.set(slot, who.name !== name && shown.name === name);
  }
  return entered ? { before, previewOnly: previewOnly && before === Infinity } : unknown;
}

export function previewDisguiseRuledOut(lines, formatid, side, index) {
  return illusionEntrances(lines, formatid, side, index).previewOnly;
}

export function settledEntrances(lines, formatid, side, index) {
  return illusionEntrances(lines, formatid, side, index).before === Infinity;
}

// A forced reading is a playback choice. Its indices refer to the
// unfiltered protocol (without non-string metadata), like illusionStays.
export function forcedBefore(lines, forced) {
  if (!forced?.length) return Infinity;
  const at = Math.min(...forced);
  if (!/^\|(switch|drag)\|/.test(lines[at])) return 0;
  return Number(lines.slice(0, at).findLast(l => l.startsWith('|turn|'))?.split('|')[2] || 0);
}

/**
 * What an old Beat Up deals to this target by a party member of each base Attack, at every
 * roll, the maxima the target can have, and how each HP under one shows: all as the
 * simulator has it.
 */
function beatUpRolls(formatid, dex, target, crit, screens) {
  const blank = species => ({ name: species, species, item: '', ability: 'No Ability', moves: ['beatup'], nature: 'Serious', evs: {}, ivs: {} });
  const members = dex.species.all().filter(sp => sp.exists && !sp.isNonstandard && !sp.battleOnly);
  const battle = new Battle({ formatid, p1: { name: 'A', team: [blank(members[0].name)] },
    p2: { name: 'B', team: [{ ...blank(target.species), level: target.level }] } });
  try {
    const [user, aimed] = battle.sides.map(side => side.active[0]), { baseStats } = aimed.baseSpecies;
    const most = ({ hp, iv }) => battle.spreadModify(baseStats, { level: aimed.level, evs: { hp }, ivs: { hp: iv } }).hp;
    const from = most({ hp: 0, iv: 0 }), to = most({ hp: 252, iv: 31 });
    const maxima = Array.from({ length: 24 }, (_, i) => Math.round(from + (to - from) * i / 23));
    const shows = new Map((target.max ? [target.max] : maxima).map(max => [max, Array.from({ length: max + 1 }, (_, hp) => {
      if (target.max) return hp;
      Object.assign(aimed, { hp, maxhp: max });
      return hp && Number(aimed.getHealth().shared.split('/')[0]);
    })]));
    Object.assign(aimed, { hp: to, maxhp: to });
    for (const screen of screens) aimed.side.addSideCondition(screen, aimed);
    const move = dex.getActiveMove('beatup'), rolls = new Map(), alike = new Map();
    battle.singleEvent('ModifyMove', move, null, user, aimed, move, move);
    move.willCrit = crit;
    for (const member of members) {
      const { atk } = member.baseStats;
      if (rolls.has(atk)) continue;
      battle.log.length = 0;
      const each = Array.from({ length: 16 }, (_, roll) => {
        battle.random = () => roll;
        move.allies = [{ name: member.name, set: { species: member.name } }];
        return battle.actions.getDamage(user, aimed, move);
      });
      if (!alike.has(each.join())) alike.set(each.join(), each);
      rolls.set(atk, alike.get(each.join()));
    }
    return { rolls, shows };
  } finally {
    battle.destroy();
  }
}

/**
 * The order a party without a preview started in, by the hits of an old Beat Up: one
 * by each member that has not fainted and has no status, in the order they stand in,
 * and as strong as its base Attack. That orders guesses only. Members never seen
 * come back without a `mon`, with how well each base Attack explains their hits.
 */
function beatUpOrder(formatid, dex, mons, size, lines, side) {
  const steps = [], out = new Set(), left = new Map(), shown = new Map(), screens = new Set(), rolled = new Map();
  let use = null;
  for (const line of lines) {
    const [, kind, who, what, hp] = line.split('|'), whom = identOf(who || '');
    if (/^-side(?:start|end)$/.test(kind) && !who.startsWith(side)) screens[kind === '-sidestart' ? 'add' : 'delete'](toID(what.replace(/^move: /, '')));
    if (!whom) continue;
    const own = whom.side === side, token = kind === '-damage' || kind === '-heal' ? what : hp;
    if (kind === 'move') {
      use = own && what === 'Beat Up' ? { hits: [], out: new Set(out) } : null;
      if (use) steps.push({ use });
    } else if (use && kind === '-crit') use.crit = true;
    // A Substitute takes a hit without showing how strong it was.
    else if (use && !own && (kind === '-activate' || kind === '-end') && /Substitute$/.test(what)) {
      use.hits.push(null);
      use.crit = false;
    }
    const entry = kind === 'switch' || kind === 'drag';
    if (entry) shown.set(who, parseDetails(what));
    if (entry || kind === '-damage' || kind === '-heal') {
      const [now, max = left.get(who)?.max] = hpNumbers(token);
      if (use && kind === '-damage' && !own && !line.includes('|[from]')) {
        const { species, level } = shown.get(who), kept = [...screens], key = JSON.stringify([species, level, max, !!use.crit, kept]);
        if (!rolled.has(key)) rolled.set(key, beatUpRolls(formatid, dex, { species, level, max: max === 100 ? 0 : max }, !!use.crit, kept));
        use.hits.push({ target: who, crit: !!use.crit, was: left.get(who).now, now, follows: use.hits.at(-1)?.target === who, ...rolled.get(key) });
        use.crit = false;
      }
      left.set(who, { now, max });
      if (own) out[/ (?!fnt)|^0/.test(token) ? 'add' : 'delete'](whom.name);
      if (own && entry) steps.push({ entry: whom.name });
    } else if (own && (kind === '-status' || kind === 'faint')) out.add(whom.name);
    else if (own && kind === '-curestatus') out.delete(whom.name);
    else if (own && kind === '-cureteam') for (const mon of mons) if (left.get(`${side}a: ${mon.name}`)?.now) out.delete(mon.name);
  }
  const attack = mon => dex.species.get(mon.species).baseStats.atk;
  const played = new Map();
  for (const [name, rows] of Object.entries(formatGuesses(formatid, battleDateOf(lines))?.spreads || {})) {
    const { atk } = dex.species.get(name).baseStats;
    played.set(atk, (played.get(atk) || 0) + rows.reduce((sum, row) => sum + row[2], 0));
  }
  const total = [...played.values()].reduce((sum, n) => sum + n, 0) || 1;
  const usual = new Map([...rolled.values()].flatMap(({ rolls }) => [...rolls.keys()]).map(atk => [atk, (played.get(atk) || 0) / total + 1e-4]));
  const share = attacks => attacks.reduce((sum, atk) => sum + usual.get(atk), 0);
  // Follow every whole HP the target can have from hit to hit, for one maximum of it and
  // one set of base Attacks behind each member never seen.
  const follow = (hit, { max, at }, atk) => {
    const shows = hit.shows.get(max), next = new Map();
    let from = hit.follows && at;
    if (!from) {
      const fits = shows.flatMap((as, hp) => as === hit.was ? [hp] : []);
      from = new Map(fits.map(hp => [hp, 1 / fits.length]));
    }
    let sum = 0;
    for (const [hp, odds] of from) {
      for (const roll of hit.rolls.get(atk)) {
        const to = Math.max(0, hp - roll);
        if (shows[to] !== hit.now) continue;
        next.set(to, (next.get(to) || 0) + odds / 16);
        sum += odds / 16;
      }
    }
    for (const [hp, odds] of next) next.set(hp, odds / sum);
    return { at: next.size ? next : null, fits: Math.log(Math.max(1e-6, sum)) };
  };
  const lead = { mon: mons[0] }, unseen = Array.from({ length: Math.max(0, (size || 0) - mons.length) }, () => ({}));
  // Follow each use in hit order, but take the first hit of every
  // use before the second of any. A later call to the same party
  // member can settle its strength before the next unseen member
  // multiplies the guesses and pushes it out of the shortlist.
  // Within a position, try critical hits first. They can separate
  // strengths still tied on the ordinary hits before pruning.
  const hits = steps.flatMap(({ use }) => use?.hits.map((hit, rank) => ({ hit, rank, use })) || [])
    .map((x, i) => ({ ...x, i })).sort((a, b) => a.rank - b.rank || Number(!!b.hit?.crit) - Number(!!a.hit?.crit));
  const through = new Map();
  let best;
  for (const rest of permutations([...mons.slice(1).map(mon => ({ mon })), ...unseen])) {
    const order = [lead, ...rest], party = order.slice();
    const calls = steps.flatMap(({ entry, use }) => {
      if (use) {
        const able = party.filter(x => !use.out.has(x.mon?.name));
        return use.hits.map((_, i) => able[i]);
      }
      const at = party.findIndex(x => x.mon?.name === entry);
      [party[0], party[at]] = [party[at], party[0]];
      return [];
    });
    // Orders with the same members behind every hit are alike, and so are those never seen.
    const hidden = [...new Set(calls)].filter(x => x && !x.mon);
    let ways = [{ fits: 0, targets: new Map(), behind: new Map() }], key = '';
    for (const { i, hit, use } of hits) {
      const x = calls[i], next = [];
      if (!hit || !x) continue;
      key += `|${x.mon ? attack(x.mon) : `unseen ${hidden.indexOf(x)}`}`;
      if (through.has(key)) { ways = through.get(key); continue; }
      for (const way of ways) {
        const alike = new Map(), among = x.mon ? [attack(x.mon)] : way.behind.get(hidden.indexOf(x)) || [...usual.keys()];
        for (const atk of among) {
          const as = hit.rolls.get(atk);
          alike.set(as, [...alike.get(as) || [], atk]);
        }
        const known = way.targets.get(hit.target);
        for (const target of known ? [known] : [...hit.shows.keys()].map(max => ({ max }))) {
          for (const attacks of alike.values()) {
            const { at, fits } = follow(hit, { max: target.max, at: target.byUse?.get(use) }, attacks[0]);
            next.push({ fits: way.fits + fits + (x.mon ? 0 : Math.log(share(attacks) / share(among))),
              targets: new Map(way.targets).set(hit.target, { max: target.max, byUse: new Map(target.byUse).set(use, at) }),
              behind: x.mon ? way.behind : new Map(way.behind).set(hidden.indexOf(x), attacks) });
          }
        }
      }
      ways = next.sort((a, b) => b.fits - a.fits).slice(0, 48);
      through.set(key, ways);
    }
    if (!best || ways[0].fits > best.ways[0].fits + 1e-9) best = { ways, order, hidden };
  }
  return best.order.map(x => {
    if (x.mon) return x;
    const likely = new Map();
    for (const { fits, behind } of best.ways) for (const atk of behind.get(best.hidden.indexOf(x)) || []) likely.set(atk, Math.max(fits, likely.get(atk) ?? -Infinity));
    return { likely: likely.size ? likely : null };
  });
}

/**
 * What a log reveals about one side's sets, for a replay that publishes no team
 * sheet: the Pokemon previewed, the level and gender their details carry, every
 * move each one chose, and the item and ability it brought. Items and
 * abilities are followed as they move - Trick, Switcheroo, Thief, Covet,
 * Magician, Pickpocket, Symbiosis, Fling, Bug Bite and Pluck; Skill Swap, Role
 * Play, Entrainment, Simple Beam, Worry Seed, Trace, Receiver, Mummy and
 * Wandering Spirit - so a line naming one is credited to the Pokemon that
 * brought it, on either side. An ability seen after Mega Evolution is the
 * Mega's, and one a move or another ability gave is nobody's set.
 *
 * Who a line is about: `[of]` names the holder of an item or ability that acts
 * on another Pokemon (Rocky Helmet, Destiny Knot, a flung Berry; Rough Skin,
 * Static, Cursed Body, Poison Touch, Frisk, Hospitality), except where the line
 * is the holder's own gain: a non-Berry item's heal (Shell Bell), a Berry the
 * healed Pokemon just ate itself (Enigma Berry), an absorbing ability's heal,
 * or Magician's and Pickpocket's take. `|cant|X|ability: A|Move|[of] Y` and
 * `-block|X|ability: A|[of] H` name the blocker's ability, and the move is Y's.
 * On an ability's heal - Volt Absorb's is its own, Hospitality's its ally's -
 * the species decides which of the two could have it. Prankster's `-hint` names
 * the last Pokemon to move. On a side with an Illusion user, a teammate's stay
 * nothing settles could have been either Pokemon: its moves and item are kept
 * as assumptions (`assumedMoves`) on both so either reading can play, never as
 * proven readings of either.
 *
 * Everything the log never showed is filled with a stated assumption, listed
 * per Pokemon in `assumed`: an ability the species has only one of is known by
 * elimination, an unseen item is none, and an unseen nature is left blank so
 * inference keeps every legal nature. `boxes` says per Pokemon whether its item
 * and ability were `read` or `assumed` (`only` for a species with one ability),
 * and its nature `unknown`.
 *
 * `standIn` gives a Pokemon with move slots the log left empty more moves to
 * choose (`standInMoves`), named in `boxes` as `standIns`, so a rebuild can
 * play a choice that never ran, or a Pokemon that never used a move any.
 * A move the log already showed is not repeated, and its priority does not
 * take another slot.
 * Item gains trace back to the same starting slots in every view.
 */
export function setsFromLog(lines, side, formatid, { standIn = false, masks = [] } = {}) {
  const dex = Dex.forFormat(formatid);
  const mons = [];
  const member = details => ({
    ...parseDetails(details), name: null, moves: [], assumedMoves: [], refusedBy: [],
    item: null, assumedItems: new Set(), barredItems: new Set(), ability: null,
  });
  let teamSize;
  for (const line of lines) {
    const p = line.split('|');
    if (p[1] === 'poke' && p[2] === side) mons.push(member(p[3]));
    if (p[1] === 'teamsize' && p[2] === side) teamSize = Number(p[3]);
  }
  const hiddenRoster = !mons.length && expandedFormat(formatid) &&
    !dex.formats.getRuleTable(dex.formats.get(formatid)).has('teampreview');
  // Without a preview a name normally identifies the returning teammate.
  // After a faint in a generation without revival the same printed name
  // belongs to a new slot. Keep separate keys while reading its evidence.
  const printed = new Map();
  if (hiddenRoster && dex.gen < 9) {
    const fainted = new Set(), current = new Map();
    lines = lines.map(line => {
      const [, kind, who] = line.split('|');
      if (who?.startsWith(side + 'a: ')) {
        if (kind === 'faint') fainted.add(who);
        if ((kind === 'switch' || kind === 'drag') && fainted.delete(who)) {
          const key = 'Replacement after faint ' + printed.size;
          printed.set(key, identOf(who).name);
          current.set(who, side + 'a: ' + key);
        }
      }
      return current.size ? line.replace(/p[12]a: [^|]+/g, id => current.get(id) || id) : line;
    });
  }
  const byName = new Map();
  const canHave = (mon, ability) => shownAbilities(dex, mon.species)
    .some(a => toID(a) === toID(ability));
  const tagsOf = line => Object.fromEntries(line.split('|').slice(2)
    .map(f => /^\[([a-z]+)\]\s*(.*)$/.exec(f.trim())).filter(Boolean).map(m => [m[1], m[2]]));

  // A trial can reassign an entrance to the Illusion user. Its original
  // switch still shows the teammate's name, shininess and possibly a forme
  // hidden in preview. Use it only here, before choosing legal sets.
  for (const line of masks.length ? lines.concat(masks) : lines) {
    const p = line.split('|');
    if (!['switch', 'drag', 'replace'].includes(p[1])) continue;
    const who = identOf(p[2]);
    if (!who || who.side !== side) continue;
    if (byName.has(who.name)) {
      // Regional formes can both use the species' default nickname.
      // Keep their keys separate only for distinct, visible preview
      // entries, without a disguise or a change of forme.
      const first = byName.get(who.name), { species } = parseDetails(p[3]);
      if (first.species === species || hiddenRoster || masks.length) continue;
      const distinct = form => dex.species.get(form).baseSpecies === who.name && mons.filter(m => m.species === form).length === 1;
      if (!distinct(first.species) || !distinct(species) || !mons.some(m => !m.name && m.species === species) ||
          mons.some(m => canHave(m, 'Illusion')) || lines.some(l => /^\|(?:replace|detailschange|-formechange|-transform|swap)\|/.test(l))) continue;
      const key = who.name + '\0' + species;
      printed.set(key, who.name);
      who.name = key;
    }
    // With no team preview the simulator immediately sends out the
    // first member. Keep first sightings in order, led by that switch.
    if (hiddenRoster) mons.push(member(p[3]));
    // A preview hides some formes (`Urshifu-*`); the Pokemon sent in shows it.
    const d = parseDetails(p[3]);
    const mon = previewMember(dex, mons, d);
    if (!mon) continue;
    mon.name = who.name;
    if (mon.species.endsWith('-*')) mon.species = d.species;
    // Some previews hide shininess until the first entrance.
    if (expandedFormat(formatid)) {
      mon.shiny = d.shiny;
      mon.gender = d.gender || mon.gender;
    }
    byName.set(who.name, mon);
  }
  // So do the hits of a Beat Up that names nobody, and what those not seen are like.
  let gaps = [], party;
  if (hiddenRoster && lines.some(line => line.startsWith(`|move|${side}a: `) && line.split('|')[3] === 'Beat Up')) {
    party = team => beatUpOrder(formatid, dex, team, teamSize, lines, side).map(({ mon }) => mon);
    const order = beatUpOrder(formatid, dex, mons, teamSize, lines, side);
    mons.splice(0, mons.length, ...order.filter(x => x.mon).map(x => x.mon));
    gaps = order.flatMap((x, at) => x.mon ? [] : [{ at, likely: x.likely }]);
  }
  // A cure of the whole team shows more of the order they started in.
  if (hiddenRoster && mons.length > 2 && lines.some(line => line.startsWith(`|-curestatus|${side}: `))) {
    const fits = permutations(mons.slice(1)).find(rest => curedInOrder([mons[0], ...rest].map(mon => mon.name), lines, side));
    if (fits) mons.splice(1, mons.length, ...fits);
  }
  for (const mon of mons) {
    if (mon.name) continue;
    const sp = dex.species.get(mon.species.replace(/-\*$/, ''));
    for (const alias of [sp.baseSpecies, sp.name]) {
      if (alias && !byName.has(alias)) byName.set(alias, mon);
    }
  }

  const previewSheets = illusionSheetsFromLog(lines, formatid, null, true);
  const unmasked = unmaskIllusion(lines, previewSheets).lines;
  const unsettledByAt = new Map(unsettledStays(lines, previewSheets).map(u => [u.at, u]));

  // Every Pokemon on either side holds an item and has an ability, and each
  // stands for whoever brought it to the battle: `origin` is that Pokemon's key
  // (`p2 Name`), or null for one nobody on a team brought - a Mega's ability, a
  // Simple Beam's. A line names what its Pokemon holds or has now, and the name
  // is credited to the origin, so an item Trick passed over or an ability
  // Skill Swap moved is credited to the Pokemon that brought it.
  // The disguise and the teammate it copies can be on the field at
  // once. Give the unsettled stay its own records, but still offer
  // its guesses to the original two sets.
  const shownKeys = new Map(), standing = new Map();
  const printedKey = who => (who ? `${who.side} ${who.name}` : null);
  const keyOf = who => {
    const key = printedKey(who), active = who && standing.get(who.slot);
    if (active && printed.size && who.side === side && printed.get(active.slice(3)) === who.name) return active;
    return key && shownKeys.get(active) === key ? active : key;
  };
  const monOf = key => (key && key.startsWith(`${side} `) ? byName.get((shownKeys.get(key) || key).slice(3)) || null : null);
  const settledHeld = new Map();
  const ambiguousStay = new Map(), itemAlternatives = new Map();
  const held = new Map();
  const lost = new Map();
  const changeHolding = (key, token) => {
    held.set(key, token);
    unhurt.delete(key);
    const other = itemAlternatives.get(key);
    if (!other) {
      settledHeld.set(key, token);
      return;
    }
    // Any candidate may have changed items. A later switch cannot recreate
    // a continuous link to either starting slot.
    for (const candidate of [shownKeys.get(key) || key, ...other]) {
      settledHeld.set(candidate, { origin: candidate, uncertain: true });
      lost.delete(candidate);
    }
  };
  const holding = (key) => {
    if (!key) return null;
    if (!held.has(key)) {
      const h = { origin: key };
      held.set(key, h);
      if (!itemAlternatives.has(key)) settledHeld.set(key, h);
    }
    return held.get(key);
  };
  /** What a line naming a Pokemon's item is about: what it holds, or what it last held. */
  const itemOf = key => holding(key) || lost.get(key) || null;
  const nameItem = (h, item) => {
    if (!h?.origin || item == null || (!item && h.maybeSpent)) return;
    const resolved = item ? dex.items.get(item).name || item : '';
    if (h.ambiguous || h.uncertain) {
      monOf(h.origin)?.assumedItems.add(resolved);
      for (const key of h.ambiguous || []) monOf(key)?.assumedItems.add(resolved);
      return;
    }
    const mon = monOf(h.origin);
    if (mon && mon.item === null) mon.item = resolved;
  };
  // Whom each Pokemon has touched since it was left with nothing: a Sticky Barb went over
  // to it then without a line. An unhurt turn only separates an earlier
  // contact from a later one while the same effects were in force.
  const touched = new Map(), unhurt = new Map();
  const steadyItems = !lines.some(line => /Magic Room|Embargo|Klutz|Dynamax/.test(line));
  const traceBarb = lines.some(l => l.includes('|[from] item: Sticky Barb') ||
    l.startsWith('|-enditem|') && l.split('|')[3] === 'Sticky Barb');
  const steady = traceBarb && steadyItems && !lines.some(l => l.startsWith('|-endability|') || l.includes('Neutralizing Gas'));
  const barbedBy = (key, removed = false) => {
    const own = holding(key), previous = own && unhurt.get(key);
    const since = previous && previous.ability === abilityOf(key) && previous.at;
    let givers = [...touched.get(key) || []].filter(([, { at }]) => at > (since || 0)).map(([token]) => token);
    // One that is known to hold the Barb gave it, whoever else was touched.
    const known = givers.filter(x => monOf(x.origin)?.item === 'Sticky Barb');
    if (known.length === 1) givers = known;
    // It holds one from here on, until it ends another turn unhurt.
    unhurt.delete(key);
    if (own && givers.length) {
      // On first contact either Pokemon could have brought it. A later
      // loss by the recipient cannot resolve its origin either.
      if (removed || !since) {
        own.uncertain = true;
        nameItem(own, 'Sticky Barb');
        for (const giver of givers) monOf(giver.origin)?.assumedItems.add('');
        givers.push(own);
      }
      nameItem(own, '');
    }
    const [barb] = givers;
    const donor = touched.get(key)?.get(barb)?.giver;
    if (removed || givers.length !== 1 || holding(donor) !== barb) {
      // A later exchange can show that a possible donor has nothing
      // now. It could have brought the item that passed without a line.
      for (const token of givers) {
        token.maybeSpent = true;
        monOf(token.origin)?.assumedItems.add('Sticky Barb');
      }
      return givers.length > 0;
    }
    nameItem(barb, 'Sticky Barb');
    changeHolding(donor, null);
    changeHolding(key, barb);
    return true;
  };
  // An Assault Vest leaves its holder no status move, and a Choice item only one move for as long
  // as it stays in. So what a Pokemon chose with the item it brought says which ones that is not.
  const binding = steadyItems ?
    dex.items.all().filter(item => item.isChoice || item.onDisableMove) : [];
  const refuses = (item, move) => {
    let no = false;
    item.onDisableMove?.call({ dex }, { moveSlots: [{ id: move.id, move: move.name }], disableMove: () => { no = true; } });
    return no;
  };
  // Whose item it is that this one still holds and nobody has read, where an item works on it at all.
  const unread = (key) => {
    const h = holding(key), mon = h && !h.ambiguous && !h.uncertain && !itemAlternatives.has(key) && monOf(h.origin);
    return mon && mon.item === null && !(monOf(key) && canHave(monOf(key), 'Klutz')) ? mon : null;
  };
  // One that a sandstorm or what lies on its side hurt holds no item that spares it of that.
  const hurtsWith = (condition, item) => {
    let hurt = false;
    const pokemon = { hasItem: id => !!item && [id].flat().includes(item.id), isGrounded: () => true, runEffectiveness: () => 0, maxhp: 24, hp: 24 };
    condition.onSwitchIn.call({ dex, effectState: { layers: 1 }, clampIntRange: () => 0, damage: () => { hurt = true; } }, pokemon);
    return hurt;
  };
  const sparing = new Map();
  const sparedBy = (from) => {
    if (!sparing.has(from)) {
      const condition = dex.conditions.get(from), falls = condition.effectType === 'Weather', items = dex.items.all();
      sparing.set(from, !binding.length ? [] : falls ? items.filter(item => item.onImmunity?.call({ dex }, condition.id, {}) === false)
        : condition.onSwitchIn && hurtsWith(condition) ? items.filter(item => !hurtsWith(condition, item)) : []);
    }
    return sparing.get(from);
  };
  const chosen = new Map();
  const choseWith = (key, move) => {
    const h = holding(key), mon = unread(key);
    if (!mon || move.id === 'struggle') return;
    const before = chosen.get(key);
    for (const item of binding) if (item.isChoice ? before?.held === h && before.id !== move.id : refuses(item, move)) mon.barredItems.add(item.name);
    // What it learns by a Mimic takes the place of the move that it was tied to.
    if (['mimic', 'sketch', 'transform'].includes(move.id)) chosen.delete(key);
    else chosen.set(key, { held: h, id: move.id });
  };
  const loseItem = (key) => {
    const h = holding(key);
    touched.delete(key);
    changeHolding(key, null);
    if (h) lost.set(key, h);
    return h;
  };
  // Which items the move can spend without a line. Keep the
  // variants that Showdown's callback makes with each one.
  const spending = new Map();
  const spends = (move) => {
    if (!spending.has(move.id)) {
      const items = [];
      if (move.onPrepareHit) for (const item of dex.items.all()) {
        let spent = false, told = false;
        const user = { ignoringItem: () => false, getItem: () => item, setItem: (id) => { spent = !id; } };
        const battle = { dex, debug() {}, runEvent() {}, add: () => { told = true; } };
        const used = { ...move };
        try { move.onPrepareHit.call(battle, {}, user, used); } catch { continue; }
        if (!spent || told) continue;
        // The type and power only order guesses. A failed type
        // read must not undo the observed loss of the item.
        try { move.onModifyType?.call(battle, used, user); } catch {}
        items.push({ name: item.name, type: used.type, basePower: used.basePower });
      }
      spending.set(move.id, items);
    }
    return spending.get(move.id);
  };
  const gainOf = (parts, tags) => {
    const who = keyOf(identOf(parts[2]));
    const other = keyOf(identOf(tags.of));
    if (parts[1] === '-item' && who && tags.from && tags.from !== 'ability: Frisk' && who !== other) {
      return { recipient: who, donor: other, item: parts[3], cause: tags.from };
    }
    if (parts[1] === '-activate' && parts[3] === 'ability: Symbiosis' && who && other) {
      return { recipient: other, donor: who, item: parts[4], cause: parts[3] };
    }
    return null;
  };
  const gainAt = at => {
    const line = unmasked[at] || '';
    return gainOf(line.split('|'), tagsOf(line));
  };
  const pairedGain = (at, parts, tags) => {
    if (parts[1] !== '-enditem' || tags.silent === undefined) return null;
    const next = gainAt(at + 1);
    if (next?.donor && next.donor === keyOf(identOf(parts[2]))
      && next.cause === tags.from && toID(next.item) === toID(parts[3])) return next;
    return null;
  };
  // Whether another Pokemon threw this Berry at the one it works on: the log tells
  // what it did first, without `[of]`, and then who threw it.
  const thrownAt = (at, who, item) => {
    for (const line of unmasked.slice(at + 1)) {
      const [, kind, holder, name] = line.split('|');
      if (['move', 'cant', 'switch', 'drag', 'upkeep'].includes(kind)) break;
      if (kind === '-enditem' && holder !== who && name === item && line.endsWith('|[from] move: Fling')) return true;
    }
    return false;
  };
  // setItem can announce the item, or even use it and print its effects,
  // before the transfer names the donor. Read that transfer just once.
  let receivedAt = -1;
  const gainAfterStart = (at, recipient, item, used = false) => {
    let next = at + 1;
    if (used) {
      while (next < unmasked.length) {
        const [, kind, who] = unmasked[next].split('|');
        if (!/^-(?:clearnegativeboost|boost|unboost|activate|start)$/.test(kind) || keyOf(identOf(who)) !== recipient) break;
        next++;
      }
      // Using the new item may also trigger a donation before the
      // original transfer is told. Leave the donation in place: the
      // ordinary reader will see it after the first item is spent.
      const shown = /^\|-item\|([^|]+)\|([^|]+)$/.exec(unmasked[next]);
      const donation = next + (shown && keyOf(identOf(shown[1])) === recipient ? 1 : 0);
      if (unmasked[donation]?.startsWith('|-activate|')) {
        const gift = gainAt(donation);
        if (gift?.recipient === recipient && (!shown || shown[2] === gift.item)) next = donation + 1;
      }
    }
    const line = unmasked[next] || '';
    if (pairedGain(next, line.split('|'), tagsOf(line))) next++;
    const gain = gainAt(next);
    if (gain?.recipient !== recipient || toID(gain.item) !== toID(item)) return null;
    // A donation triggered by using an item can give a second copy of it.
    if (used && !(gain.donor && unmasked[next].startsWith('|-item|'))) return null;
    return { gain, at: next };
  };
  const receiveItem = ({ donor, recipient, item, cause }) => {
    const empty = holding(recipient);
    const restored = /^(ability: Harvest|move: Recycle)$/.test(cause) && lost.get(recipient);
    const moved = donor ? holding(donor) : restored || { origin: null };
    // Stock donorless gains require an empty slot. Some custom mods also use
    // tagged gains to replace an item, so this proof needs the stock effect.
    const effect = /^(ability|move): (.+)$/.exec(cause);
    const table = effect?.[1] === 'ability' ? 'Abilities' : 'Moves';
    const id = toID(effect?.[2]);
    if (donor || (Dex.data[table][id] && dex.data[table][id] === Dex.data[table][id])) nameItem(empty, '');
    nameItem(moved, item);
    if (donor) changeHolding(donor, null);
    changeHolding(recipient, moved);
  };
  const switchedIn = new Map();
  const abilities = new Map();
  const abilityOf = (key) => {
    if (!key) return null;
    if (!abilities.has(key)) abilities.set(key, switchedIn.get(key) || { origin: key });
    return abilities.get(key);
  };
  const nameAbility = (a, ability) => {
    if (!a?.origin || !ability) return;
    const resolved = dex.abilities.get(ability).name || ability;
    if (a.ambiguous) {
      const candidates = [a.origin, a.ambiguous].map(monOf).filter(m => m && canHave(m, ability));
      if (candidates.length === 1 && candidates[0].ability === null) candidates[0].ability = resolved;
      return;
    }
    const mon = monOf(a.origin);
    if (mon && mon.ability === null && canHave(mon, ability)) mon.ability = resolved;
  };
  const movesets = new Map();
  const movesetOf = (key) => {
    if (!key) return null;
    if (!movesets.has(key)) movesets.set(key, { origin: key });
    return movesets.get(key);
  };
  // With several possible disguisers the single-user sheet cannot settle the
  // entrance. Offer the move to all of them. Only the replay can pick one.
  const masksInPreview = mons.filter(m => canHave(m, 'Illusion'));
  const disguisers = expandedFormat(formatid) ? masksInPreview : [];
  const pools = disguisers.length > 1 && new Map(disguisers.map(mon =>
    [mon, replayMovePool(dex, formatid, dex.species.get(mon.species).id)]));
  const possibleHolders = pools && [...byName].filter(([, mon]) => pools.has(mon)).map(([name]) => side + ' ' + name);
  const addMove = (ms, name, assumed = false, choice) => {
    const move = dex.moves.get(name);
    if (!ms?.origin || !move.exists || move.id === 'struggle') return;
    if (ms.acquired?.has(move.id)) return;
    const mon = monOf(ms.origin);
    const others = pools && mon && disguisers.filter(other => other !== mon && pools.get(other).has(move.id));
    // A move none of the disguisers can use favors the displayed
    // teammate for every choice on the same stay, including earlier
    // shared moves competing for its remaining slots.
    if (pools && choice && mon && !pools.has(mon)) {
      (ms.chosen ||= new Set()).add(move.name);
      if (!others.length) ms.own = true;
      if (ms.own) for (const name of ms.chosen) (mon.preferred ||= new Set()).add(name);
    }
    // If the displayed species lacks one of the moves, try the whole
    // stay on a possible disguiser before filling its slots with guesses
    // from earlier stays. The moves remain optional on every candidate.
    if (others?.length) {
      // A disclosed user's own choices take priority over moves it
      // might have made on somebody else's stay. Both remain guesses.
      if (choice && pools.has(mon)) (mon.preferred ||= new Set()).add(move.name);
      (ms.offered ||= new Set()).add(move.name);
      const pool = ms.pool ||= replayMovePool(dex, formatid, dex.species.get(mon.species).id);
      if (pool?.size && !pool.has(move.id)) ms.borrowed = true;
      if (ms.borrowed) for (const other of others) {
        if ([...ms.offered].every(m => pools.get(other).has(toID(m)))) {
          other.assumedMoves = [...ms.offered, ...other.assumedMoves.filter(m => !ms.offered.has(m))];
        }
      }
    }
    if (ms.ambiguous || assumed || others?.length) {
      for (const candidate of [mon, monOf(ms.ambiguous), ...others || []]) {
        if (candidate && !candidate.moves.includes(move.name) && !candidate.assumedMoves.includes(move.name)) {
          candidate.assumedMoves.push(move.name);
        }
      }
      return;
    }
    if (!mon) return;
    if (!mon.moves.includes(move.name)) mon.moves.push(move.name);
    // Keep the actual choice with its original slot. Its public name may
    // be a disguise, or belong to someone who copied this moveset.
    if (choice) (mon.choices ??= new Map()).set(move.name, choice);
  };
  const isMega = (details) => {
    const species = details ? dex.species.get(parseDetails(details).species) : null;
    return !!species && (!!species.isMega || /^Mega/.test(species.forme || ''));
  };

  // Which of two Pokemon a line names has an ability, by the species of whoever
  // brought the one each has now, as it is shown, in its current forme or its base one.
  const shownAs = new Map();
  const couldHave = (key, ability) => {
    const holder = abilityOf(key)?.origin ?? key;
    const species = holder && dex.species.get(shownAs.get(holder) || monOf(holder)?.species || '');
    if (!species?.exists) return false;
    return [species, dex.species.get(species.baseSpecies)]
      .some(sp => shownAbilities(dex, sp.name).some(a => toID(a) === toID(ability)));
  };

  // The `move:` conditions each field slot's Pokemon started, and on whom.
  const startedAt = new Map();
  const slotOf = ident => /^(p\d[a-d]?):/.exec(String(ident || ''))?.[1] || null;

  let lastMover = null, lastMove = null;
  const permanent = new Map();
  let trick = null;
  const eating = new Map();
  const ateOwn = new Set();
  const powering = new Set();
  const barbed = new Set(), leftField = pools && new Set();

  // The HP each was last seen with, and the ability that heals its holder on the way out (Regenerator).
  const left = new Map(), [mends] = dex.abilities.all().filter(({ onSwitchOut }) => /\.heal\(/.test(String(onSwitchOut)));

  const unfinished = expandedFormat(formatid) && new Map();
  const unextended = unfinished && new Map();
  const lasting = lengthened(dex, unmasked, unfinished, unextended);
  for (const [idx, line] of unmasked.entries()) {
    const p = line.split('|');
    const kind = p[1];
    const tags = tagsOf(line);
    const from = tags.from || '';
    const who = identOf(p[2]);
    const entering = ['switch', 'drag', 'replace'].includes(kind);
    let sKey = entering ? printedKey(who) : keyOf(who);
    if (entering && printed.size && who?.side === side) {
      const alias = who.name + '\0' + parseDetails(p[3]).species;
      if (printed.has(alias)) sKey = side + ' ' + alias;
    }
    const stay = unsettledByAt.get(idx);
    if (stay && ([...standing].some(([slot, key]) => slot !== who.slot && key === sKey) ||
      unmasked.slice(idx + 1, stay.end).some(l => {
        const [, event, ident] = l.split('|');
        return (event === 'switch' || event === 'drag') && printedKey(identOf(ident)) === sKey;
      }))) {
      left.delete(sKey);
      const alias = sKey + '\0' + idx;
      shownKeys.set(alias, sKey);
      sKey = alias;
    }
    const oKey = keyOf(identOf(tags.of));
    // Only what its user held then lets a screen, a weather or a terrain last that long.
    if (unextended && unextended.has(idx)) {
      const holder = unread(oKey || lastMover);
      if (holder) (holder.unextended ??= new Set()).add(unextended.get(idx));
    }
    if (lasting.has(idx)) nameItem(holding(oKey || lastMover), lasting.get(idx));
    else if (unfinished && unfinished.has(idx)) nameItem({ ...holding(oKey || lastMover), uncertain: true }, unfinished.get(idx));
    if (['switch', 'drag', 'replace', 'detailschange'].includes(kind) && sKey) shownAs.set(sKey, parseDetails(p[3]).species);
    if (['move', 'switch', 'drag', 'turn', 'upkeep'].includes(kind)) {
      ateOwn.clear();
      lastMove = null;
    }
    if (kind === 'swap' && unsettledByAt.size && who && /^[0-3]$/.test(p[3])) {
      const other = who.side + 'abcd'[p[3]];
      const before = standing.get(other);
      standing.set(other, standing.get(who.slot));
      standing.set(who.slot, before);
    }
    if (entering && sKey) {
      const slot = who.slot;
      if (leftField && kind !== 'replace') leftField.add(monOf(standing.get(slot)));
      standing.set(slot, sKey);
    }
    if (['switch', 'drag', 'replace', '-transform'].includes(kind)) chosen.delete(sKey);
    if (kind === '-damage' && from === 'item: Sticky Barb') barbed.add(sKey);
    if (steady && kind === 'upkeep') {
      for (const key of standing.values()) if (!barbed.has(key)) unhurt.set(key, { at: idx, ability: abilityOf(key) });
      barbed.clear();
    }

    // A Pokemon switched in has the ability and moveset it brought, or once it
    // has Mega Evolved, the Mega's ability: what Transform or another ability
    // gave it is gone. On an unsettled Illusion switch-in, the stay's origin is
    // ambiguous between the Pokemon shown and the Illusion user.
    const hp = sKey && /^(\d+)(?:\/(\d+))?(?: |$)/.exec({ switch: p[4], drag: p[4], replace: p[4], '-damage': p[3], '-heal': p[3], '-sethp': p[3] }[kind] || '');
    if (hp) {
      const [, now, max] = hp.map(Number), was = left.get(sKey);
      // With several possible disguisers the two HP readings can belong to different Pokémon.
      if (mends && masksInPreview.length < 2 && ['switch', 'drag'].includes(kind) && was?.now && was.max === max && now > was.now && !unsettledByAt.has(idx) && !ambiguousStay.has(sKey)) {
        nameAbility(abilityOf(sKey), mends.name);
      }
      left.set(sKey, { now, max });
    }
    if ((kind === 'switch' || kind === 'drag') && sKey) {
      const zoroarkName = stay && previewSheets[stay.side]?.members.find(m => m.illusion)?.name;
      const ambiguous = zoroarkName ? `${stay.side} ${zoroarkName}` : null;
      if (ambiguous) ambiguousStay.set(sKey, ambiguous);
      else ambiguousStay.delete(sKey);
      const token = ambiguous ? { origin: sKey, ambiguous } : { origin: sKey };
      abilities.set(sKey, switchedIn.get(sKey) || token);
      movesets.set(sKey, permanent.has(sKey) ? { ...token, acquired: permanent.get(sKey) } : token);
      // With multiple Illusion users the public replacement, if
      // any, settles the stay. Otherwise the item can come from any
      // of them, including when it is first named on its recipient.
      const others = ambiguous ? [ambiguous] : possibleHolders && monOf(sKey) && lines[idx] === line && possibleHolders;
      if (others) {
        itemAlternatives.set(sKey, others);
        held.set(sKey, { origin: sKey, ambiguous: others });
      } else {
        itemAlternatives.delete(sKey);
        const prev = settledHeld.has(sKey) ? settledHeld.get(sKey) : { origin: sKey };
        settledHeld.set(sKey, prev);
        held.set(sKey, prev);
      }
    }
    if ((kind === '-mega' || (kind === 'detailschange' && isMega(p[3]))) && sKey && !switchedIn.has(sKey)) {
      switchedIn.set(sKey, { origin: null });
      abilities.set(sKey, switchedIn.get(sKey));
    }

    if (kind === '-terastallize') {
      // Of one that can be the Pokemon shown or an Illusion of it, either can have that type.
      const mon = monOf(sKey), other = ambiguousStay.get(sKey);
      if (mon && !other) mon.teraType = p[3];
      else if (other) for (const one of [mon, monOf(other)]) if (one) one.assumedTera ??= p[3];
    }
    if (kind === '-zpower' && sKey) powering.add(sKey);
    // One that charges (Focus Punch) says that its user chose it, also where it never comes to use it.
    const announced = sKey && announcedMove(dex, p, from);
    if (announced && (kind === '-singleturn' || expandedFormat(formatid))) addMove(movesetOf(sKey), announced.name, kind !== '-singleturn');
    if (announced && kind === '-singleturn' && binding.length) choseWith(sKey, announced);
    if (expandedFormat(formatid) && sKey) {
      if (sKey === lastMover && p[4] && (kind === '-start' || kind === '-activate')) {
        const acquired = acquiredMove(dex, formatid, lastMove, p);
        if (acquired) {
          const ms = movesetOf(sKey);
          const ids = new Set(ms.acquired).add(acquired.id);
          movesets.set(sKey, { ...ms, acquired: ids });
          if (acquired.permanent) permanent.set(sKey, new Set(permanent.get(sKey)).add(acquired.id));
          const mon = ms.origin && monOf(ms.origin);
          if (mon) (mon.acquired ??= new Set()).add(acquired.id);
        }
      }
    }
    // `|-activate|X|move: Pursuit`: a foe goes after X as it leaves. What stops that one
    // (a confusion) comes next, and then no line names its move.
    if (kind === '-activate' && p[3] === 'move: Pursuit') {
      const hunter = identOf(unmasked[idx + 1]?.split('|')[2]);
      if (sKey && hunter && !sKey.startsWith(`${hunter.side} `)) addMove(movesetOf(keyOf(hunter)), 'Pursuit');
    }
    // `|-waiting|X|Y`: Y had chosen a move that X's joins with, and no line
    // names it if Y then falls asleep on it or is knocked out.
    if (kind === '-waiting' && sKey === lastMover && lastMove) {
      const ms = movesetOf(keyOf(identOf(p[3])));
      const mon = ms?.origin && monOf(ms.origin);
      const options = mon ? awaitedMoves(dex, formatid, lastMove, mon.species) : [];
      for (const move of options) addMove(ms, move.name, options.length > 1);
    }
    if (kind === 'move') {
      lastMover = sKey;
      lastMove = p[3];
      const spent = sKey && tags.notarget === undefined && spends(dex.moves.get(p[3]));
      if (spent?.length) {
        // One that failed may have failed before or after it took the item.
        if (tags.still === undefined) {
          const owner = monOf(loseItem(sKey)?.origin);
          if (owner && standIn) owner.spent = { name: p[3], items: spent };
        } else if (holding(sKey)) holding(sKey).maybeSpent = true;
      }
      if (powering.delete(sKey)) {
        const ms = movesetOf(sKey);
        const mon = ms?.origin === sKey && monOf(sKey);
        // One that transformed uses the moves of another with its own crystal.
        const species = mon ? mon.species : ms?.origin && ms.origin !== sKey && monOf(sKey) && shownAs.get(ms.origin);
        const optionsFor = species => zMoveOptions(formatid, species, p[3], poweredBase(dex, p[3], from));
        // The two teams are read separately. On the copied side offer
        // the base moves as guesses, never the other side's crystal.
        const copied = !ms?.ambiguous && ms?.origin !== sKey && monOf(ms?.origin);
        if (copied) copied.copiedBases = optionsFor(copied.species).map(o => o.move);
        if (mon && ms.ambiguous) {
          // A powered choice under a possible disguise suggests a request
          // for either actor, without revealing either one's item or slot.
          for (const candidate of [mon, monOf(ms.ambiguous)]) {
            if (candidate) candidate.zOptions = optionsFor(candidate.species);
          }
        } else if (species && !ms.ambiguous) {
          const options = optionsFor(species);
          const items = new Set(options.map(o => o.item));
          const moves = new Set(options.map(o => o.move));
          if (items.size === 1) nameItem(holding(sKey), options[0].item);
          if (moves.size === 1) addMove(ms, options[0].move);
          if (options.length && mon) mon.zOptions = options;
        }
        // A status Z-Move also names the underlying move in the log.
        if (tags.anim) addMove(ms, tags.anim, false, !from && p[3] === 'Z-' + tags.anim && lines[idx]);
      } else if (!from || broughtForward(from)) {
        // A locked release can be the continuation of a called move.
        // Count the original choice on the line where it was made.
        if (!calledRelease(dex, unmasked, idx, p)) addMove(movesetOf(sKey), p[3], false, !from && lines[idx]);
        // A called move may have locked the user between choosing and
        // acting. A failure before naming a target need not set a lock.
        if (!from && sKey && binding.length && (p[4] || tags.still === undefined)) choseWith(sKey, dex.moves.get(p[3]));
      } else if (/^move: /.test(from) && dex.moves.get(p[3]).isZ) {
        // One that calls with the power of a crystal turns an attack into the Z-Move of its
        // type, whatever the crystal: one of its own moves of that type, where it calls those.
        const ms = movesetOf(sKey), mon = ms?.origin && !ms.ambiguous && monOf(ms.origin);
        const options = mon ? new Set(zMoveOptions(formatid, mon.species, p[3]).map(o => o.move)) : [];
        const own = [...options].filter(move => callerNeedsMove(dex, formatid, from.slice(6), move));
        if (own.length) mon.calledOne = own;
      } else if (/^move: /.test(from) && callerNeedsMove(dex, formatid, from.slice(6), p[3])) {
        // A move called from the user's own slots can also show that
        // a ban on that move came after the replay.
        addMove(movesetOf(sKey), p[3], false, lines[idx]);
      } else if (/^move: /.test(from) && callerNeedsMove(dex, formatid, from.slice(6), p[3], true)) {
        // The target may never act. Keep this a guess, since the
        // move could have been acquired or the target disguised.
        const first = unmasked[idx - 1]?.split('|');
        if (first?.[1] === 'move' && first[2] === p[2] && first[3] === from.slice(6)) {
          addMove(movesetOf(keyOf(identOf(first[4]))), p[3], true);
        }
      }
    }
    // `|cant|X|ability: A|Move|[of] Y` - Armor Tail, Queenly Majesty, Dazzling,
    // Damp: X's ability stopped Y's move, which Y's own move line already named.
    if (kind === 'cant' && p[4] && !from) {
      if (/^ability: /.test(p[3] || '')) nameAbility(abilityOf(sKey), p[3].slice(9));
      else {
        const caller = callerBeforeRefusal(dex, unmasked[idx - 1], p[2]);
        if (!caller || callerNeedsMove(dex, formatid, caller, p[4])) addMove(movesetOf(sKey), p[4], false, lines[idx]);
      }
      // `|cant|X|move: Imprison|Move`: a condition one foe started refused X's
      // move, and the simulator says it does so only when that foe knows it.
      const side = slotOf(p[2])?.slice(0, 2);
      const holders = [...startedAt].filter(([slot, started]) => slot.slice(0, 2) !== side && started.has(p[3]));
      if (/^move: /.test(p[3] || '') && holders.length
        && refusalNeedsHolderMove(dex, formatid, p[3], p[4])) {
        // If several foes started the effect, offer the move to each
        // without requiring it on any particular set.
        for (const [, started] of holders) addMove(movesetOf(started.get(p[3])), p[4], holders.length > 1);
      }
    }
    if (['switch', 'drag', 'replace', 'faint'].includes(kind)) startedAt.delete(slotOf(p[2]));
    if (kind === '-start' && /^move: /.test(p[3] || '') && sKey && slotOf(p[2])) {
      if (!startedAt.has(slotOf(p[2]))) startedAt.set(slotOf(p[2]), new Map());
      startedAt.get(slotOf(p[2])).set(p[3], sKey);
    }
    if (kind === '-end' && /^move: /.test(p[3] || '')) startedAt.get(slotOf(p[2]))?.delete(p[3]);
    // Only a move that can be used asleep goes on to what else can stop it.
    if (kind === 'cant' && p[3] === 'slp' && sKey) {
      const ms = movesetOf(sKey), next = unmasked[idx + 1]?.split('|') || [];
      const on = next[2] === p[2] && (next[1] === 'cant' || next[1] === '-activate' && /^(?:confusion|move: Attract)$/.test(next[3]));
      for (const key of on ? [ms?.origin, ms?.ambiguous].filter(Boolean) : []) if (monOf(key)) monOf(key).wentOn = true;
    }
    // `|cant|X|move: Throat Chop`, `|cant|X|frz` - a condition refused X's
    // choice without naming it: the choice was one of the moves that
    // condition refuses (a frozen Pokemon's was no move that thaws it).
    if (kind === 'cant' && !p[4] && p[3]) {
      const ms = movesetOf(sKey);
      const mon = ms?.origin && !ms.ambiguous ? monOf(ms.origin) : null;
      if (mon && !mon.refusedBy.includes(p[3])) mon.refusedBy.push(p[3]);
    }

    // Items. Trick and Switcheroo swap what two Pokemon hold, then name what each
    // now holds (`-item`) or what one gave and got nothing back for (`-enditem`,
    // silent). A one-way transfer prints `-item` with its donor in `[of]`,
    // sometimes preceded by a silent `-enditem` for the same transfer.
    if (kind === '-activate' && /^move: (Trick|Switcheroo)$/.test(p[3] || '') && sKey && oKey) {
      const mine = holding(sKey);
      const theirs = holding(oKey);
      changeHolding(sKey, theirs);
      changeHolding(oKey, mine);
      // One recipient can already have used its new item by the time the
      // other is told it got nothing. Keep what each gave at the exchange.
      trick = { [sKey]: mine, [oKey]: theirs };
    }
    // This field names the forme's required item. A blank field
    // leaves the starting item open.
    if (kind === '-mega' && p[4]) nameItem(holding(sKey), p[4]);
    // A Berry says when it is eaten. One that waits for a later move (Micle Berry) ends
    // once more under its name, also where somebody else's was thrown at this one.
    const waited = kind === '-enditem' && p.length === 4 && dex.items.get(p[3]);
    if (waited && waited.isBerry && waited.condition) continue;
    if (kind === '-enditem' && sKey) {
      // Cud Chew repeats the consumption and the Berry's effect.
      // Even a thrown Berry is announced this way. Neither line
      // identifies or spends the item the eater holds now.
      if (tags.eat !== undefined && unmasked[idx - 1] === `|-activate|${p[2]}|ability: Cud Chew`) {
        eating.set(sKey, toID(p[3]));
        continue;
      }
      // A gain already read at consumption can also have a silent
      // loss immediately before it. Neither line moves the item twice.
      if (idx + 1 === receivedAt && pairedGain(idx, p, tags)) continue;
      if (/^move: (Trick|Switcheroo)$/.test(from)) {
        const given = trick?.[sKey];
        nameItem(given, p[3]);
        // The silent loss says the token received in the swap was empty.
        // Only a token still tracing to a starting slot proves it was empty then.
        if (trick && Object.hasOwn(trick, sKey)) {
          const token = holding(sKey);
          // One that held nothing gave this away: it came to it without a line (a Sticky
          // Barb, from one that it touched), maybe from the one that has nothing now.
          if (given) nameItem(token, '');
          else for (const item of [p[3], '']) monOf(token?.origin)?.assumedItems.add(item);
          changeHolding(sKey, null);
        }
      } else {
        if (pairedGain(idx, p, tags)) continue;
        if (waited?.onStart) {
          const receipt = gainAfterStart(idx, sKey, p[3], true);
          if (receipt) {
            receiveItem(receipt.gain);
            receivedAt = receipt.at;
          }
        }
        // Used up, knocked off, flung, or eaten by a Bug Bite or Pluck, whose
        // user then eats a Berry it did not bring.
        if (tags.eat !== undefined && !from) ateOwn.add(sKey);
        if (p[3] !== 'Sticky Barb' || !barbedBy(sKey, true)) nameItem(itemOf(sKey), p[3]);
        loseItem(sKey);
        if (from === 'stealeat' && oKey) eating.set(oKey, toID(p[3]));
      }
    }
    if (idx !== receivedAt && (kind === '-item' || kind === '-activate')) {
      const gain = gainOf(p, tags);
      if (kind === '-item' && sKey && /^move: (Trick|Switcheroo)$/.test(from)) {
        // A silent transfer before the exchange can leave no origin to
        // follow. The announced receipt still fills this slot.
        if (!holding(sKey)) changeHolding(sKey, { origin: null });
        nameItem(holding(sKey), p[3]);
      } else if (gain) receiveItem(gain);
      else if (kind === '-item' && sKey && (from || !gainAfterStart(idx, sKey, p[3]))) {
        const token = holding(sKey), shown = monOf(sKey);
        // Several possible disguisers leave the entry item open. Try it
        // first on a teammate who has not already entered without it.
        if (leftField && shown && !from && token?.origin === sKey && lines[idx] === line && dex.items.get(p[3]).onStart) {
          token.uncertain = true;
          for (const candidate of new Set([shown, ...disguisers])) {
            if (leftField.has(candidate)) candidate.assumedItems.add('');
            candidate.assumedItems.add(p[3]);
          }
        } else nameItem(token, p[3]);
      }
    }
    if (kind === '-activate' && /^item: /.test(p[3] || '')) {
      // A stolen or flung Berry can announce its activation on the
      // eater without ever occupying the eater's item slot.
      const item = p[3].slice(6);
      if (eating.get(sKey) === toID(item)) eating.delete(sKey);
      else if (tags.consumed === undefined || !thrownAt(idx, p[2], item)) nameItem(itemOf(sKey), item);
    }
    if (kind === '-activate' && p[3] === 'move: Poltergeist') nameItem(holding(sKey), p[4]);
    if (kind === '-block' && /^item: /.test(p[3] || '')) nameItem(holding(sKey), p[3].slice(6));
    // An effect credited to an item: with `[of]` naming another Pokemon, that
    // one holds it - Rocky Helmet, Destiny Knot, a flung Berry - except where
    // the line is the holder's own heal (Shell Bell, or a Berry it just ate).
    if (traceBarb && kind === '-damage' && !from && sKey && lastMover && lastMover !== sKey && dex.moves.get(lastMove).flags.contact) {
      if (!touched.has(lastMover)) touched.set(lastMover, new Map());
      // A switch can hide the transfer until after a swap, a removal,
      // or another contact. Follow the item at the time of this hit.
      const offered = holding(sKey);
      for (const token of offered ? [offered] : touched.get(sKey)?.keys() || []) {
        touched.get(lastMover).set(token, { giver: sKey, at: idx });
        if (!holding(lastMover)) token.maybeSpent = true;
      }
    }
    if (kind === '-damage' && /^[A-Z]/.test(from) && unread(sKey)) for (const item of sparedBy(from)) unread(sKey).barredItems.add(item.name);
    if (/^item: /.test(from) && kind !== '-item' && kind !== '-enditem') {
      const item = from.slice(6);
      const ownGain = kind === '-heal' && (!dex.items.get(item).isBerry || ateOwn.has(sKey));
      if (!tags.of && eating.get(sKey) === toID(item)) eating.delete(sKey);
      else if (item === 'Sticky Barb' && barbedBy(sKey)) { /* named as its giver's */ }
      else if (tags.of || !thrownAt(idx, p[2], item)) nameItem(itemOf(oKey && oKey !== sKey && !ownGain ? oKey : sKey), item);
    }

    // Abilities, only ever as the species could have them. A changed ability
    // prints `-ability|X|New|Old|[from] effect`: X had Old, and with `[of] Y`
    // - Trace, Receiver, Role Play, Entrainment - New is what Y has.
    if (kind === '-ability' && sKey) {
      if (from && p[4] && !p[4].startsWith('[')) {
        nameAbility(abilityOf(sKey), p[4]);
        if (oKey) nameAbility(abilityOf(oKey), p[3]);
        abilities.set(sKey, oKey ? abilityOf(oKey) : { origin: null });
      } else if (from === 'ability: Trace') {
        nameAbility(abilityOf(sKey), 'Trace');
        if (oKey) nameAbility(abilityOf(oKey), p[3]);
        abilities.set(sKey, oKey ? abilityOf(oKey) : { origin: null });
      } else if (!from) {
        const copy = blockedCopy(unmasked, idx);
        nameAbility(abilityOf(copy ? keyOf(identOf(copy.holder)) : sKey), p[3]);
      }
    }
    // `-activate|X|Skill Swap|A|B|[of] Y`: X had B and Y had A, and they swap;
    // between allies both are left blank. Wandering Spirit swaps the same way.
    if (kind === '-activate' && /^(move: )?Skill Swap$/.test(p[3] || '') && sKey && oKey) {
      if (p[5]) nameAbility(abilityOf(sKey), p[5]);
      if (p[4]) nameAbility(abilityOf(oKey), p[4]);
      const mine = abilityOf(sKey);
      abilities.set(sKey, abilityOf(oKey));
      abilities.set(oKey, mine);
    }
    if (kind === '-activate' && /^ability: /.test(p[3] || '')) {
      nameAbility(abilityOf(sKey), p[3].slice(9));
      // An entry ability can name an opposing move slot without
      // the foe choosing it. Offer the move to the possible owners
      // so an old replay can use it even after a later ban.
      if (oKey && p[4] && !p[4].startsWith('[') && expandedFormat(formatid) &&
          /\.moveSlots\b/.test(String(dex.abilities.get(p[3].slice(9)).onStart))) {
        addMove(movesetOf(oKey), p[4], true);
      }
      // `-activate|H|ability: Mummy|X|[ability] Old`: X had Old, and now H's.
      const victim = keyOf(identOf(p[4]));
      if (victim && tags.ability) {
        nameAbility(abilityOf(victim), tags.ability);
        abilities.set(victim, { origin: abilityOf(sKey)?.origin ?? null });
      }
    }
    if ((kind === '-start' || kind === '-end') && /^ability: /.test(p[3] || '')) nameAbility(abilityOf(sKey), p[3].slice(9));
    // `-block|X|ability: A|[of] H` - Aroma Veil, Sweet Veil, Flower Veil - H's.
    if (kind === '-block' && /^ability: /.test(p[3] || '')) nameAbility(abilityOf(oKey || sKey), p[3].slice(9));
    if (kind === '-hint' && /Prankster/.test(p[2] || '')) nameAbility(abilityOf(lastMover), 'Prankster');
    if (kind === '-transform' && sKey) {
      if (/^ability: /.test(from)) nameAbility(abilityOf(sKey), from.slice(9));
      const target = keyOf(identOf(p[3]));
      abilities.set(sKey, target ? abilityOf(target) : { origin: null });
      movesets.set(sKey, target ? movesetOf(target) : { origin: null });
    }
    // An effect credited to an ability. With `[of]` naming another Pokemon, that
    // one holds it - Rough Skin, Static, Cursed Body, Poison Touch, Liquid Ooze,
    // Frisk, Hospitality - except where the line is the holder's own gain: an
    // absorbing ability's heal, or Magician's and Pickpocket's take. Otherwise,
    // and on a heal, the species decides between the two.
    if (/^ability: /.test(from) && kind !== '-ability' && kind !== '-transform') {
      const ability = from.slice(9);
      const ownGain = kind === '-heal' || (kind === '-item' && !/^ability: Frisk$/.test(from));
      const candidates = oKey && oKey !== sKey && !ownGain ? [oKey] : [sKey, oKey];
      for (const key of candidates) {
        if (couldHave(key, ability)) { nameAbility(abilityOf(key), ability); break; }
      }
    }
  }

  const sets = [];
  const assumed = [];
  const boxes = [];
  for (const mon of mons) {
    const species = dex.species.get(mon.species.replace(/-\*$/, ''));
    const abilities = shownAbilities(dex, species.name);
    const notes = [];
    let ability = mon.ability;
    const name = mon.name || species.baseSpecies;
    const asleep = mon.wentOn && ![...mon.moves, ...mon.assumedMoves].some(m => dex.moves.get(m).sleepUsable) && asleepMove(dex, species, formatid);
    if (asleep) mon.assumedMoves.push(asleep.name);
    if (mon.calledOne && !mon.calledOne.some(m => mon.moves.includes(m))) {
      mon.assumedMoves.push(mon.calledOne.toSorted((a, b) => dex.moves.get(b).basePower - dex.moves.get(a).basePower)[0]);
    }
    // When trial slots are scarce, try shared moves on their
    // displayed Illusion user first. Leave room on the other
    // candidates for legal moves nobody else has accounted for.
    if (pools && mon.assumedMoves.length) {
      const pool = pools.get(mon) || replayMovePool(dex, formatid, species.id);
      const rank = move => mon.preferred?.has(move) ? 2 : pool?.size && !pool.has(toID(move)) ? -1 :
        disguisers.some(other => other.preferred?.has(move)) ? 0 : 1;
      mon.assumedMoves.sort((a, b) => rank(b) - rank(a));
    }
    const extraMoves = mon.assumedMoves.filter(m => !mon.moves.includes(m)).slice(0, Math.max(0, 4 - mon.moves.length));
    let moves = [...mon.moves, ...extraMoves];
    const fallbackMove = !moves.length ? standInMove(dex, species, formatid) : null;
    // A choice that never ran may have been a move the log never showed, of
    // any priority, including one only a hook gives. Every bracket the shown
    // moves do not already cover gets one: the unseen moves can be any of
    // them, so the four-move cap would leave some out (an unseen Trick Room
    // after two positive brackets, and a Pokemon knocked out before it moved).
    const standIns = standIn && moves.length < 4
      ? standInMoves(dex, species, Infinity, formatid, moves, mon.refusedBy)
      : [];
    moves = [...moves, ...standIns];
    // Keep the first nonempty observation as the search's starting guess.
    // The full set of possible observations is used for eligibility.
    const assumedItem = [...mon.assumedItems].find(Boolean);
    boxes.push({
      item: mon.item === null ? 'assumed' : 'read',
      ability: ability ? 'read' : abilities.length === 1 ? 'only' : 'assumed',
      nature: 'unknown',
      teraType: mon.teraType ? 'read' : 'assumed',
      ...(expandedFormat(formatid) && {
        shownMoves: mon.moves.slice(), entered: !!mon.name,
        ...(mon.spent && { spent: mon.spent }),
        ...(mon.acquired && { acquired: [...mon.acquired] }),
        ...(mon.species.endsWith('-*') && {
          maskedForm: mon.species, species: 'assumed', ability: mon.ability ? 'read' : 'assumed',
        }),
      }),
      ...(mon.zOptions ? { zOptions: mon.zOptions } : {}),
      ...(mon.copiedBases?.length && { copiedBases: mon.copiedBases }),
      ...(mon.item === null && assumedItem ? { assumedItem } : {}),
      ...(mon.item === null && mon.assumedItems.size ? { assumedItems: [...mon.assumedItems] } : {}),
      ...(mon.item === null && mon.unextended && { unextended: [...mon.unextended] }),
      ...(mon.item === null && mon.barredItems.size ? { barredItems: [...mon.barredItems] } : {}),
      ...(extraMoves.length ? { assumedMoves: extraMoves } : {}),
      ...(standIns.length ? { standIns } : {}),
    });
    if (!ability && abilities.length === 1) ability = abilities[0];
    if (!ability) {
      ability = abilitiesByStatus(formatid, { name, species: species.name, level: mon.level }, abilities, lines, side)[0] || '';
      notes.push(`ability ${ability || 'none'} (one of ${abilities.join(', ')})`);
    }
    if (mon.item === null) notes.push(assumedItem ? `item ${assumedItem} (under a possible Illusion)` : 'no item');
    notes.push('any nature');
    if (mon.moves.length < 4) notes.push(`${mon.moves.length} move${mon.moves.length === 1 ? '' : 's'} seen`);
    if (extraMoves.length) notes.push(expandedFormat(formatid)
      ? `${extraMoves.join(', ')} suggested by the log`
      : `${extraMoves.join(', ')} seen under a possible Illusion`);
    if (standIns.length) notes.push(`${standIns.join(', ')}, which it never used, for moves it never showed`);
    const set = {
      name: printed.get(name) || name,
      species: species.name,
      item: mon.item ?? assumedItem ?? '',
      ability,
      moves,
      nature: '',
      gender: mon.gender,
      shiny: mon.shiny,
      level: mon.level || 50,
      ...((mon.teraType || mon.assumedTera) && { teraType: mon.teraType || mon.assumedTera }),
      evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      // Champions does not dynamax, and this level is packed with the set.
      // It marks a movepool the log did not fill: an action that never showed
      // its move cannot be ordered by speed, because a move it did not reveal
      // may have another priority. A full four seen moves leave it unset.
      ...(mon.moves.length < 4 ? { dynamaxLevel: 0 } : {}),
    };
    Object.defineProperty(set, 'boxes', {
      value: { ...boxes[boxes.length - 1], fallbackMove },
    });
    if (mon.choices) Object.defineProperty(set, 'choices', { value: mon.choices });
    sets.push(set);
    assumed.push({ name: set.name, notes });
  }
  if (standIn && expandedFormat(formatid)) {
    const date = battleDateOf(lines);
    const seen = guessTeam(formatid, sets, date, { lines, unmasked, side });
    const guessed = hiddenRoster && teamSize > seen.length ? completeRoster(formatid, seen, teamSize, date, gaps) : seen;
    return {
      sets: guessed, boxes: guessed.map(set => set.boxes),
      assumed: guessed.map((set, i) => ({
        name: set.name, notes: [
          ...(assumed.find(x => x.name === set.name)?.notes || []).filter(note => /move(s)? seen|suggested by the log|nature/.test(note)),
          ...(set.boxes.maskedForm ? [`forme ${set.species} (preview shows ${set.boxes.maskedForm})`] :
            set.boxes.species === 'assumed' ? [`species ${set.species} (never sent out)`] : []),
          ...(set.boxes.item === 'assumed' ? [`item ${set.item || '(none)'}`] : []),
          ...(set.boxes.ability === 'assumed' ? [`ability ${set.ability}`] : []),
          ...(set.boxes.standIns.length ? [`unseen moves guessed: ${set.boxes.standIns.join(', ')}`] : []),
        ],
      })),
    };
  }
  return { sets, assumed, boxes, gaps, party };
}

// A move only one of the two species can learn can settle a disguise
// even when it switched out before a replacement line. Grade the moves
// of that whole stay under the proved name. Keep the original positions
// for the swap-aware replacement check below.
export function chosenMoveLines(lines, formatid) {
  if (lines.some(l => l.startsWith('|swap|'))) return lines;
  const sheets = illusionSheetsFromLog(lines, formatid, null, true);
  return Object.keys(sheets).length ? unmaskIllusion(lines, sheets).lines : lines;
}

/**
 * Chosen moves the replay shows and the real set has, but neither reading kept.
 * A replacement settles Illusion, Ally Switch moves the pending observations,
 * and moves used through another set or effect do not belong to this set.
 */
export function chosenMovesMissing(lines, side, real, read, dex, asRead = read) {
  const sp = dex.species.get(real.species);
  const names = new Set([real.name, real.species, sp.name, sp.baseSpecies].filter(Boolean));
  // A concrete set can carry a typed variant while the public choice
  // shows only its common battle ID. Accept either spelling of that
  // choice, but never let one typed variant stand in for another when
  // the protocol actually named the variant.
  const choices = moves => new Set(moves.flatMap(m => [toID(m), dex.moves.get(m).id]));
  const realMoves = choices(real.moves || []);
  const have = choices([...(read.moves || []), ...(asRead.moves || [])]);
  const transformed = new Set();
  // The moves shown in each position since its last switch-in, with the name
  // each was shown under, kept until it leaves or a `|replace|` names who
  // showed them.
  const pending = new Map();
  const missing = new Set();
  const settle = (pos, by = null) => {
    for (const { name, move } of pending.get(pos) || []) if (names.has(by ?? name)) missing.add(move);
    pending.delete(pos);
  };
  for (const [i, line] of lines.entries()) {
    const p = String(line).split('|');
    const who = String(p[2] || '');
    if (!who.startsWith(side)) continue;
    const pos = who.slice(0, 3);
    const name = who.split(': ').slice(1).join(': ');
    if (p[1] === 'switch' || p[1] === 'drag') { settle(pos); transformed.delete(pos); }
    if (p[1] === 'replace') settle(pos, name);
    if (p[1] === '-transform') transformed.add(pos);
    if (p[1] === 'swap') {
      const from = 'abcd'.indexOf(String(p[2] || '')[2]);
      const to = Number(p[3]);
      if (from >= 0 && to >= 0) {
        const a = `${side}${'abcd'[from]}`, b = `${side}${'abcd'[to]}`;
        const pa = pending.get(a), pb = pending.get(b);
        if (pb === undefined) pending.delete(a); else pending.set(a, pb);
        if (pa === undefined) pending.delete(b); else pending.set(b, pa);
        const ta = transformed.has(a), tb = transformed.has(b);
        if (tb) transformed.add(a); else transformed.delete(a);
        if (ta) transformed.add(b); else transformed.delete(b);
      }
    }
    const shown = p[1] === 'move' ? p[3] : p[1] === 'cant' && p[4] && !/^ability: /.test(p[3] || '') ? p[4] : null;
    if (!shown || transformed.has(pos)) continue;
    if (p[1] === 'cant' && callerBeforeRefusal(dex, lines[i - 1], who)) continue;
    const from = /\|\[from\]\s*([^|]*)/.exec(line)?.[1] || '';
    if (from || p[1] === 'move' && calledRelease(dex, lines, i, p)) continue;
    const move = toID(shown);
    if (move === 'struggle' || !realMoves.has(move) || have.has(move)) continue;
    if (!pending.has(pos)) pending.set(pos, []);
    pending.get(pos).push({ name, move: dex.moves.get(move).name });
  }
  for (const pos of [...pending.keys()]) settle(pos);
  return [...missing];
}
/**
 * A sheet's sets as the log shows them: Open Team Sheets publish neither a
 * nickname nor shininess, and both are printed in every line that names the
 * Pokemon, so they are taken from the log, matched by species.
 */
export function withLogIdentity(sets, lines, side, formatid) {
  const seen = setsFromLog(lines, side, formatid).sets;
  return sets.map((set) => {
    const mon = seen.find(m => sameSpecies(m.species, set.species || set.name));
    return mon ? { ...set, name: mon.name, shiny: mon.shiny, gender: mon.gender || set.gender } : set;
  });
}

// A species can replace a move slot before the leads appear. On a
// mismatch ask the same BattleStart callback as the simulator, with
// the supplied set, and only accept a slot the callback left behind.
function startingMoves(formatid, dex, set) {
  const species = dex.species.get(set.species || set.name);
  const condition = dex.conditions.getByID(species.id);
  if (!condition.onBattleStart) return [];
  let battle;
  try {
    battle = new Battle({ formatid, p1: { name: 'A', team: Teams.pack([set]) } });
    const mon = battle.p1.pokemon[0];
    battle.singleEvent('BattleStart', condition, mon.speciesState, mon);
    return mon.baseMoves;
  } catch {
    return [];
  } finally { battle?.destroy(); }
}

/**
 * Check a supplied team against what a log shows of it, for a replay with no
 * team sheet: the Pokemon it previewed, every move each one used, and the item
 * and ability each one showed.
 */
export function crossCheckLog(lines, side, formatid, packedTeam) {
  const { sets, boxes } = setsFromLog(lines, side, formatid);
  const mine = Teams.unpack(packedTeam);
  const problems = [];
  const dex = Dex.forFormat(formatid);
  const moveId = m => dex.moves.get(m).id || toID(m);
  for (const [j, seen] of sets.entries()) {
    const got = mine.find(s => sameSpecies(s.species || s.name, seen.species));
    if (!got) { problems.push(`${seen.species} appears in the log but not in the supplied team`); continue; }
    const assumed = new Set([...(boxes[j]?.standIns || []), ...(boxes[j]?.assumedMoves || [])].filter(Boolean).map(toID));
    const moves = (got.moves || []).map(moveId);
    let initial;
    for (const move of seen.moves) {
      if (!assumed.has(toID(move)) && !moves.includes(moveId(move))) {
        initial ??= startingMoves(formatid, dex, got);
        if (initial.includes(moveId(move))) continue;
        problems.push(`${seen.species} used ${move}, which the supplied set lacks`);
      }
    }
  }
  return problems;
}

/** Keep a concrete imported team, a published sheet or only the fields
 * attributed by the replay, separately from any playable completion. */
export function teamEvidence(source, teams, known, channel) {
  return teams.map((packed, i) => {
    if (known[i]) return Teams.unpack(packed);
    if (source.sheets?.[i]) return setsFromSheet(source.sheets[i]);
    const read = setsFromLog(source.lines, `p${i + 1}`, source.formatid, { channel });
    const evidence = read.sets.map((set, j) => ({
      ...set, nature: null, evs: null, ivs: null,
      ...(read.boxes[j].maskedForm && { maskedForm: read.boxes[j].maskedForm }),
      moves: set.moves.filter(m => !read.boxes[j].assumedMoves?.includes(m)),
      item: read.boxes[j].item === 'assumed' ? null : set.item,
      ability: read.boxes[j].ability === 'assumed' ? null : set.ability,
    }));
    const size = Teams.unpack(packed).length;
    while (evidence.length < size) {
      evidence.push({ species: null, name: null, item: null, ability: null, moves: [], nature: null, evs: null, ivs: null });
    }
    return evidence;
  });
}

export function alignedTeam(source, packed, i, supplied = true) {
  if (!packed) return null;
  if (!expandedFormat(source.formatid)) return alignSpeciesToSheet(packed, source.sheets?.[i]);
  if (!supplied) return packed;
  const side = `p${i + 1}`;
  const size = source.lines.find(l => l.startsWith(`|teamsize|${side}|`));
  if (size && !source.lines.some(l => l.startsWith(`|poke|${side}|`)) && Teams.unpack(packed).length !== Number(size.split('|')[3])) {
    throw new Error(`${side}: the replay announces a team of ${size.split('|')[3]} Pokémon. Supply the entire roster.`);
  }
  const { sets, party } = setsFromLog(source.lines, side, source.formatid);
  return teamInLogOrder(source.formatid, packed, sets, side, party);
}

/**
 * Which supplied team belongs to which side, read off the species each side
 * previewed: a player's own team can sit on either side of someone else's
 * replay.
 */
export function teamsForSides(lines, teams) {
  const previewed = ['p1', 'p2'].map(side => {
    const preview = lines.filter(l => l.startsWith(`|poke|${side}|`));
    const entries = preview.length ? preview : lines.filter(l => l.startsWith(`|switch|${side}`) || l.startsWith(`|drag|${side}`));
    return entries.map(l => toID(parseDetails(l.split('|')[3]).species));
  });
  const overlap = (packed, i) => (packed ? Teams.unpack(packed) : [])
    .filter(s => previewed[i].some(sp => sameSpecies(sp, s.species || s.name))).length;
  const straight = overlap(teams[0], 0) + overlap(teams[1], 1);
  const swapped = overlap(teams[1], 0) + overlap(teams[0], 1);
  return swapped > straight ? [teams[1], teams[0]] : teams;
}

/**
 * Choices in an input log that the simulator will refuse to replay.
 *
 * `getChoice()` (`sim/side.ts:331`) records a target only when `targetLoc` is
 * non-zero, and an auto-chosen target leaves it zero - so a move needing a
 * target can be written down without one. Replaying that line takes the
 * explicit path, which rejects it (`sim/side.ts:663`). The log is unreplayable
 * through no fault of ours. The same defect arrives through `/choose default`.
 *
 * Worth naming out loud: a source with any of these cannot be reproduced
 * exactly, because the choice that was really made cannot be expressed.
 */
export function unreplayableChoices(inputLog, dex, formatid) {
  if (formatid && Dex.formats.get(formatid).gameType === 'singles') return [];
  const choosable = new Set(['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf']);
  const found = new Set();
  for (const line of inputLog || []) {
    const m = /^>p[1-4] (.+)$/.exec(String(line));
    if (!m || m[1].startsWith('team ')) continue;
    for (const part of m[1].split(',')) {
      const choice = part.trim();
      if (!choice.startsWith('move ')) continue;
      const rest = choice.slice(5)
        .replace(/ (mega|megax|megay|zmove|ultra|dynamax|gigantamax|max|terastallize)$/, '');
      if (/ [-+]?[1-3]$/.test(rest)) continue;
      const move = dex.moves.get(rest.trim());
      if (move.exists && choosable.has(move.target)) found.add(move.name);
    }
  }
  return [...found];
}

/** Time the battle started, falling back to the timestamp of a local recording. */
export function battleDateOf(log, fallback) {
  const lines = Array.isArray(log) ? log : String(log || '').split('\n');
  const first = lines.find(line => /^\|t:\|[1-9]\d{8,}$/.test(line));
  const raw = first ? Number(first.slice(4)) : fallback;
  if (!raw) return null;
  const date = new Date(typeof raw === 'number' ? raw * 1000 : raw);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Normalise any source into `{ kind, formatid, battleDate, players,
 * packedTeams, lines, inputLog, seed }`.
 *
 * `lines` is the observed protocol log as watched - no filtering, so the caller
 * can decide what noise means. Only `inTodaysLines` touches those of a replay.
 */
export function loadSource(file) {
  return parseSource(file, fs.readFileSync(file, 'utf8'));
}

/** A saved source, including a replay read directly from a corpus bundle. */
export function parseSource(file, raw) {
  if (file.endsWith('.log.json')) {
    const data = JSON.parse(raw);
    const inputLog = Array.isArray(data.inputLog) ? data.inputLog : String(data.inputLog || '').split('\n');
    const players = playerOptionsFromInputLog(inputLog);
    const start = inputLog.find(l => l.startsWith('>start '));
    const options = start ? JSON.parse(start.slice(start.indexOf('{'))) : {};
    return {
      kind: 'recording',
      file,
      formatid: options.formatid || toID(data.format || ''),
      // Re-simulation writes fresh protocol timestamps. The date of the
      // original battle is known only if reconstruction carried it forward.
      battleDate: data.reconstructed ? data.battleDate ?? data.inference?.source?.battleDate ?? null
        : /(?:^|[\\/])scripted[\\/]/.test(file) ? null : battleDateOf(data.log, data.timestamp),
      usageFormat: data.usageFormat ?? data.inference?.source?.usageFormat,
      players: players.map(p => p.name),
      packedTeams: players.map(p => p.team),
      sheets: sheetsFromLog(data.log || []),
      lines: data.log || [],
      inputLog,
      seed: options.seed || data.seed || null,
    };
  }

  if (file.endsWith('.html') || file.endsWith('.json')) {
    const link = file.endsWith('.html') ? null : JSON.parse(raw);
    const lines = link
      ? String(link.log || '').split('\n').map(line => line.replace(/\r$/, ''))
      : logFromReplayHtml(raw);
    return replaySource(link, lines, file, raw);
  }

  throw new Error(`unsupported source "${file}" - expected a .log.json, a saved .html replay or a replay link's .json`);
}

/** Share the replay reader between a downloaded file and a corpus entry. */
export function replaySource(link, lines = String(link.log || '').split('\n').map(line => line.replace(/\r$/, '')), file = null, raw = '') {
  const tier = formatFromTier(lines), told = inTodaysLines(lines);
  const formatid = formatWhenPlayed(tier, told, link?.id, link?.uploadtime);
  const bo3 = lines.some(line => line.startsWith('|tier|') && /\s\(Bo3\)\s*$/.test(line));
  return {
    kind: 'replay',
    file,
    formatid,
    usageFormat: link?.formatid || (bo3 ? `${tier}bo3` : tier),
    battleDate: battleDateOf(lines),
    players: playersFromLog(lines),
    packedTeams: [null, null], // a replay never carries stat points
    sheets: sheetsFromLog(lines),
    // a page the client's Download button saved names its replay, and a link's
    // .json is the replay, a private one's password apart
    replayId: link ? (link.password ? `${link.id}-${link.password}pw` : link.id || null)
      : /<input\b[^>]*\bname="replayid"[^>]*\bvalue="([^"]+)"/.exec(raw)?.[1] || null,
    lines: told,
    inputLog: null,
    seed: null,
  };
}
