/** The same blind grade for each format, including the Reg M-D control.
 * Truth is consulted in a separate pass. No guesses, saved dice or search
 * outcomes from the generator are supplied to the inference. */
import fs from 'node:fs';
import { Session } from 'node:inspector';

const sample = () => {
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.setSamplingInterval', { interval: 6000 });
  session.post('Profiler.start');
  let at = performance.now();
  return end => {
    const ms = performance.now() - at;
    if (ms < 120000 && !end) return;
    session.post('Profiler.stop', {}, (error, { profile } = {}) => {
      if (!profile) return;
      const parents = new Map(), frames = new Map(), counts = new Map();
      for (const { id, children, callFrame } of profile.nodes) {
        for (const x of children || []) parents.set(x, id);
        frames.set(id, (callFrame.functionName || '?') + '@' + callFrame.url.split('/').at(-1) + ':' + (callFrame.lineNumber + 1));
      }
      for (const id of profile.samples) {
        const path = [];
        for (let f = id; f; f = parents.get(f)) {
          const label = frames.get(f);
          if (!path.length || /mjs:/.test(label)) path.push(label);
          if (path.length >= 5) break;
        }
        const key = path.join(' ');
        counts.set(key, 1 + (counts.get(key) || 0));
      }
      fs.writeSync(2, 'SAMPLE ' + Math.round(ms) + ' ' + profile.samples.length + ' ' + JSON.stringify([...counts].sort((a,b) => b[1]-a[1]).slice(0,32)) + '\n');
      if (!end) session.post('Profiler.start');
      else session.disconnect();
      at = performance.now();
    });
  };
};
import path from 'node:path';
import { createRequire } from 'node:module';
import { battleLines } from './protocol.mjs';
import { baseFormat, expandedFormat } from './formats.mjs';
import { alignedTeam, channelOf, chosenMoveLines, chosenMovesMissing, loadSource, playerOptionsFromInputLog, replaySource, setsFromLog } from './replay-source.mjs';
import { hash, readRows, withheldIds } from './replay-corpus.mjs';
import { verifiedReplay } from './reconstruct.mjs';
import { mimicRecipe, playMimic, readIntents, usageSpreads } from './mimic.mjs';
import { playFuzz } from './fuzz.mjs';
import { plantRecipe, PLANT_DATE } from './replay-plants.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { clearCensus, eventsNow } from './inference/census.mjs';
import { searchReplay } from './inference/replay-search.mjs';
import { fullEvs, packedSpread, containsSpread, STAT_IDS } from './inference/knowledge.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';
import { closedUsageFor, outsideUsageFields } from './inference/usage.mjs';
import { trainingFor, replayMovePool } from './replay-teams.mjs';
import { evKnowledge, evSets } from './inference/evs.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Dex, Teams, TeamValidator, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const simulator = require('../../package.json').dependencies['pokemon-showdown'].split('#').at(-1);
const fingerprint = lines => hash(battleLines(lines).join('\n'));
const ids = ['p1', 'p2'];

export async function playInput(inputLog, watch = false) {
  const selected = new Map();
  const stream = new BattleStream({ keepAlive: true });
  const errors = [];
  const drain = (async () => {
    for await (const chunk of stream) {
      for (const line of String(chunk).split('\n')) if (line.startsWith('|error|')) errors.push(line);
    }
  })();
  try {
    for (const line of inputLog) {
      if (!line.startsWith('>')) continue;
      await stream.write(line.trimEnd());
      if (!watch || !line.startsWith('>player ')) continue;
      const side = stream.battle[line.split(' ')[1]];
      const choose = side.choose;
      side.choose = function (text) {
        const accepted = choose.call(this, text);
        if (accepted) for (const action of this.choice.actions) {
          if (action.choice !== 'move') continue;
          const slot = this.team.indexOf(action.pokemon.set);
          const key = `${this.id}:${slot}`;
          if (!selected.has(key)) selected.set(key, new Set());
          selected.get(key).add(toID(action.originalChoice?.split(' ')[1] || action.moveid));
        }
        return accepted;
      };
    }
    const raw = stream.battle.log.join('\n');
    const channels = extractChannelMessages(raw, [-1, 0, 1, 2]);
    return { channels, selected, players: playerOptionsFromInputLog(inputLog), errors, format: stream.battle.format };
  } finally { stream.destroy(); await drain; }
}

function problems({ players, format, errors }) {
  const validator = TeamValidator.get(format);
  return errors.concat(ids.flatMap((id, i) => {
    if (!players[i]?.team) return [id + ' missing team'];
    return validator.validateTeam(Teams.unpack(players[i].team)) || [];
  }));
}

function shownMoves(set) {
  const box = set.boxes || {};
  const assumed = [...box.assumedMoves || [], ...box.standIns || []].map(toID);
  return box.shownMoves || set.moves.filter(m => !assumed.includes(toID(m)));
}

function withPlayers(log, players) {
  return log.map(line => {
    const m = /^>player (p[12]) /.exec(line);
    if (!m) return line;
    const player = players[Number(m[1].slice(1)) - 1];
    return player ? `>player ${m[1]} ${JSON.stringify(player)}` : line;
  });
}

// The existing VGC grade gives a hidden set extra unchosen moves so
// priority alternatives survive. Keep its raw score. Separately test a
// legal witness with just the shown and actually submitted moves plus
// enough of the other candidates to fill the set. Never transfer this
// successful simulation back to the inference or change its answers.
async function reduceControl(inputs, original, inputLog) {
  const { formatid, known, sets, observed, channel } = inputs;
  const { dex, ruleTable } = TeamValidator.get(formatid);
  const players = original.players.map((player, s) => {
    if (known[s]) return player;
    const team = Teams.unpack(player.team);
    for (const [i, set] of team.entries()) {
      if (set.moves.length <= ruleTable.maxMoveCount) continue;
      const keep = new Set(shownMoves(sets[s][i]).map(m => dex.moves.get(m).id));
      for (const move of original.selected.get(`p${s + 1}:${i}`) || []) keep.add(move);
      const required = m => keep.has(dex.moves.get(m).id);
      let spare = ruleTable.maxMoveCount - set.moves.filter(required).length;
      set.moves = set.moves.filter(m => required(m) || spare-- > 0);
    }
    return { ...player, team: Teams.pack(team) };
  });
  const result = await playInput(withPlayers(inputLog, players));
  if (!problems(result).length && verifiedReplay(observed, result.channels[channel], false, result.channels[-1]).match) return result;
}

export function sourceGame(spec) {
  const dir = path.dirname(spec.file);
  if (withheldIds(spec.span ? path.dirname(dir) : dir, spec.format).has(spec.id)) throw new Error('replay withheld');
  const row = spec.index == null ? JSON.parse(fs.readFileSync(spec.file, 'utf8')) : readRows(spec.file, spec.span)[spec.index];
  if (row.private || row.password || row.id !== spec.id || hash(row.log) !== spec.sha256) throw new Error('source changed since selection');
  const source = replaySource(row);
  if (baseFormat(source.formatid) !== spec.format.replace(/bo3$/, '')) throw new Error(`unexpected tier ${source.formatid}`);
  return source;
}

export async function fixture(spec) {
  if (spec.kind === 'recorded') {
    if (hash(fs.readFileSync(spec.file)) !== spec.sha256) throw new Error('recording changed since selection');
    const saved = loadSource(spec.file);
    const played = await playInput(saved.inputLog);
    if (played.format.id !== spec.format) throw new Error('unexpected recording format');
    const asSaved = fingerprint(played.channels[-1]) === fingerprint(saved.lines);
    const lines = played.channels[spec.channel];
    return {
      source: { formatid: saved.formatid, battleDate: saved.battleDate, usageFormat: saved.usageFormat,
        players: saved.players, lines, sheets: [null, null] },
      played, inputLog: saved.inputLog, battle: fingerprint(played.channels[-1]),
      ended: lines.some(l => /^\|(?:win|tie)\|/.test(l)), recording: { asSaved, problems: problems(played) },
    };
  }
  const source = spec.file ? sourceGame(spec)
    : { formatid: spec.format.replace(/bo3$/, ''), usageFormat: spec.format, battleDate: PLANT_DATE };
  const { formatid } = source;
  if (['public', 'regression'].includes(spec.kind)) return { source };
  let recipe;
  if (spec.kind === 'mimic' && !expandedFormat(formatid)) {
    recipe = mimicRecipe('mimic:' + spec.id, source);
    if (!recipe) throw new Error('missing sheets or mimic teams rejected by the format');
  } else {
    const intents = spec.kind === 'mimic' ? readIntents(source.lines, formatid) : null;
    const rosters = intents && ids.map(side => {
      const shown = source.lines.filter(l => l.startsWith(`|poke|${side}|`));
      return shown.length ? shown.map(l => l.split('|')[3].split(',')[0]) : intents.order[side];
    });
    recipe = plantRecipe({
      formatid, n: spec.id, varied: spec.kind === 'fuzz', rosters, intents,
      cap: intents ? Math.max(1, Math.min(12, intents.last)) : spec.cap,
    });
  }
  const game = recipe.intents ? await playMimic(recipe) : await playFuzz(recipe);
  const played = await playInput(game.inputLog);
  const errors = problems(played);
  if (errors.length) throw new Error('invalid planted team or input: ' + errors.join(' '));
  if (fingerprint(game.ch1) !== fingerprint(played.channels[1])) throw new Error('planted battle did not replay');
  const lines = played.channels[spec.channel];
  return {
    source: { ...source, sheets: [null, null], lines, players: played.players.map(p => p.name) },
    played, inputLog: game.inputLog, ended: game.ended, cap: recipe.cap, followed: game.followed, slots: game.slots, battle: fingerprint(played.channels[-1]),
  };
}

function enter(source, played, channel) {
  const { formatid, players, battleDate, usageFormat } = source;
  const observed = source.lines.filter(l => !l.startsWith('|showteam|'));
  const known = ids.map((_, s) => s + 1 === channel);
  const sets = ids.map((side, s) => known[s]
    ? Teams.unpack(alignedTeam(source, played.players[s].team, s))
    : setsFromLog(observed, side, formatid, { standIn: true, channel }).sets);
  return {
    formatid, sets, observed, playerNames: players, known, channel, sampleSeed: 1, threads: 1, battleDate, usageFormat,
    usage: expandedFormat(formatid) ? null : usageSpreads()?.spreads,
  };
}

// First pass over the public history. Try both sides blind, then replay
// the proposed commands from scratch. Even a witness has no range grade
// until the full inference has read the hidden equipment and spreads.
export async function screenGame(game, format, maxTrials) {
  clearCensus();
  const start = eventsNow(), began = Date.now();
  let phase = 'source';
  const out = {};
  try {
    const source = replaySource(game);
    if (baseFormat(source.formatid) !== format.replace(/bo3$/, '')) throw new Error(`unexpected tier ${source.formatid}`);
    phase = 'sets';
    const inputs = enter(source, null, channelOf(source.lines));
    phase = 'search';
    const trial = await searchReplay({ ...inputs, maxTrials }, null, { priorityPools: !expandedFormat(inputs.formatid) });
    if (!trial) {
      out.result = 'NO_START';
    } else {
      const { built, work } = trial;
      out.trials = work.rebuilds;
      out.probes = work.probes;
      out.diff = built.report.diffs?.[0];
      out.result = 'INCOMPLETE';
      if (built.report.complete) {
        phase = 'replay';
        const fresh = await playInput(built.inputLog);
        const legal = problems(fresh);
        const check = verifiedReplay(inputs.observed, fresh.channels[inputs.channel], true, fresh.channels[-1]);
        if (legal.length) {
          out.result = 'ILLEGAL';
          out.error = legal.slice(0, 3).join(' ');
        } else if (check.match) {
          out.result = 'WITNESS';
          out.commands = hash(built.inputLog.join('\n'));
        } else {
          out.result = 'DIVERGED';
          out.diff = check.diff;
        }
      }
    }
  } catch (e) {
    out.phase = phase;
    out.error = String(e.message || e).slice(0, 500);
    if (e.conflict) out.conflict = e.conflict;
    out.result = e.conflict ? 'INCOMPATIBLE' : phase === 'source' ? 'UNREADABLE' : e.noStart ? 'NO_START' : 'ERROR';
  }
  return { ...out, events: eventsNow() - start, ms: Date.now() - began };
}

const includes = (values, value) => values.some(v => toID(v) === toID(value));

/** Check what the log reader attributed separately from what a completion
 * has to assume. A guessed move, ability or species isn't a conclusion. */
function checkSet({ choices, dex, p, initial, read, real, eq }) {
  const misread = [], removed = [];
  const [evs, nature, ivs] = packedSpread(real);
  const unresolved = initial.boxes?.species === 'assumed';
  if (!p.contains(evs, nature, ivs)) removed.push('spread/nature/IVs');
  if (p.teraTypes?.length && real.teraType && !includes(p.teraTypes, real.teraType)) removed.push('Tera type');
  for (const [field, values] of [['item', eq?.items], ['ability', eq?.abilities]]) {
    if (initial.boxes?.[field] === 'read' && toID(initial[field]) !== toID(real[field])) misread.push(field);
    if (!unresolved && values && !includes(values, real[field])) removed.push(field);
  }
  if (eq?.classes?.length) {
    const valid = eq.classes.some(c => (initial.boxes.item !== 'assumed' || includes(c.items, real.item)) &&
      (initial.boxes.ability !== 'assumed' || includes(c.abilities, real.ability)) && containsSpread(c.knowledge, evs, real.nature));
    if (!valid) removed.push('equipment/spread combination');
  }
  for (const move of chosenMovesMissing(choices, p.side, real, read, dex, initial)) misread.push(`move ${move}`);
  return { misread, removed };
}

// A party attack can suggest different orders with and without the unseen
// species. Grade each visible member in its inference slot. The simulator
// still plays alternatives in the original order of the supplied team.
export function gradingOrder(team, sets) {
  if (!sets.some(set => set.boxes?.species === 'assumed')) return team;
  if (team.length !== sets.length) throw new Error('Supplied roster size differs from the inferred roster');
  const left = team.slice();
  const ordered = sets.map(set => {
    if (set.boxes?.species === 'assumed') return null;
    const i = left.findIndex(real => real.species === set.species);
    if (i < 0) throw new Error('No supplied team member for ' + set.species);
    return left.splice(i, 1)[0];
  });
  return ordered.map(set => set || left.shift());
}

function gradeEvidence(inf, inputs, truth, witness) {
  const { formatid, battleDate, usageFormat, choices, channel, known, sets } = inputs;
  const dex = Dex.forFormat(formatid);
  const snapshot = channel > 0 && closedUsageFor(formatid, battleDate, usageFormat);
  const { cap, evs } = trainingFor(formatid);
  const missing = [], removed = [], misread = [], outside = [], invalid = [], pokemon = [];
  const stats = {
    slots: 0, seen: 0, narrower: 0, bits: 0, exact: 0, bounded: 0,
    ...(evs && { stored: 0, storedOnly: 0, setBits: 0 }),
    items: 0, abilities: 0, itemFixed: 0, abilityFixed: 0, natureFixed: 0, movesRead: 0,
  };
  const hidden = inf.pokemon.filter(p => !p.known), whole = evs && evSets(evKnowledge(trainingFor(formatid)));
  for (const [s, team] of (truth || sets).entries()) {
    if (known[s]) continue;
    for (const [i, real] of team.entries()) {
      stats.slots++;
      const id = `p${s + 1}:${i}`;
      const p = hidden.find(p => p.id === id);
      const initial = sets[s][i];
      if (!p || !initial || hidden.filter(x => x.id === id).length !== 1) { missing.push(id); continue; }
      const eq = inf.equipment?.get(id);
      const read = inf.sets?.[s]?.[i] || initial;
      const before = misread.length + removed.length;
      if (truth) {
        const check = checkSet({ choices, dex, p, initial, read, real, eq });
        misread.push(...check.misread.map(f => `${id} ${real.species} ${f}`));
        removed.push(...check.removed.map(f => `${id} ${real.species} ${f}`));
        if (snapshot) outside.push(...outsideUsageFields(snapshot, dex, initial, real).map(f => `${id} ${f}`));
      }
      if (witness) {
        const trial = witness[s]?.[i];
        if (!trial || !p.contains(...packedSpread(trial))) invalid.push(id);
      }
      const left = evs && evSets(inf.knowledge.get(id));
      pokemon.push({
        id, species: real.species, seen: p.seen, ...(evs && { sets: left }), kept: misread.length + removed.length === before, spreads: p.spreads,
        witness: !invalid.includes(id), exact: STAT_IDS.filter(stat => p.stats[stat]?.count === 1),
      });
      if (!p.seen) continue;
      stats.seen++;
      if (p.from > p.spreads) stats.narrower++;
      // EV totals count vectors, not their IV/nature combinations.
      // A useful stored-stat bound need not remove a whole vector.
      if (evs && Object.keys(p.initialStats || {}).length) {
        stats.stored++;
        if (p.from === p.spreads) stats.storedOnly++;
      }
      if (p.from && p.spreads) stats.bits += Math.log2(p.from / p.spreads);
      if (evs) stats.setBits += Math.log2(whole / left);
      for (const stat of STAT_IDS) {
        const r = p.stats[stat];
        if (r?.count === 1) stats.exact++;
        if (r && r.count <= cap) stats.bounded++;
      }
      const kn = inf.knowledge.get(id);
      stats.natureFixed += Number((p.natures?.length ?? kn.natures?.size ?? (kn.nature ? 1 : 0)) === 1);
      const items = eq?.items?.length ?? (initial.boxes?.item === 'read' ? 1 : null);
      const abilities = eq?.abilities?.length ?? (initial.boxes?.ability === 'read' ? 1 : null);
      if (items) stats.items++;
      if (abilities) stats.abilities++;
      stats.itemFixed += Number(items === 1);
      stats.abilityFixed += Number(abilities === 1);
      stats.movesRead += shownMoves(initial).length;
    }
  }
  if (hidden.length !== stats.slots || missing.length) throw new Error('ungraded hidden slots ' + missing.join(','));
  if (inf.joints?.length) {
    const linked = indexJoints(inf.joints);
    const valid = teams => linksAllow(linked, new Map(teams.flatMap((team, s) =>
      team.map((set, i) => [`p${s + 1}:${i}`, fullEvs(set.evs)]))));
    if (truth && !valid(truth)) removed.push('team stat link');
    if (witness && !valid(witness)) invalid.push('team stat link');
  }
  stats.bits = +stats.bits.toFixed(5);
  if (evs) stats.setBits = +stats.setBits.toFixed(5);
  return {
    pokemon, stats, misread, outside, invalid, removed: outside.length ? [] : removed,
    ...(outside.length && { removedOutside: removed }),
    ...(snapshot && { usage: snapshot.format + '/' + snapshot.month }),
  };
}

// An exclusion is disproved as soon as one legal assignment with the
// same commands produces the same channel in a new simulator. A miss
// with these particular commands says nothing about other choices.
async function alternatives(inf, inputs, teams, played, inputLog, limit, seed) {
  const { known, sets, observed, choices, channel, formatid, battleDate, usageFormat } = inputs;
  const snapshot = channel > 0 && closedUsageFor(formatid, battleDate, usageFormat);
  const validator = TeamValidator.get(formatid);
  const { dex } = validator, training = trainingFor(formatid);
  const trials = new Map(), bad = [];
  const original = played.players.map(p => Teams.unpack(p.team));
  const links = inf.joints?.length && indexJoints(inf.joints);
  const order = k => parseInt(hash(seed + ':' + k).slice(0, 8), 16);
  for (const p of inf.pokemon.filter(p => p.seen && !p.known)) {
    const s = ids.indexOf(p.side), i = Number(p.id.split(':')[1]);
    const initial = sets[s][i];
    const real = teams[s][i];
    const slot = original[s].findIndex(x => x.species === real.species);
    if (known[s] || slot < 0 || initial.boxes?.species === 'assumed') continue;
    const eq = inf.equipment?.get(p.id);
    const read = inf.sets?.[s]?.[i] || initial;
    const add = (field, patch) => {
      const trial = { ...original[s][slot], ...patch };
      if (snapshot && outsideUsageFields(snapshot, dex, initial, trial).length) return;
      if (!trials.has(field)) trials.set(field, []);
      trials.get(field).push({ trial, p, initial, read, s, i, slot, eq, order: order(p.id + JSON.stringify(patch)) });
    };
    for (const n of dex.natures.all()) if (n.name !== real.nature) add('nature', { nature: n.name });
    const spread = fullEvs(real.evs);
    for (const stat of STAT_IDS) {
      const range = p.stats[stat];
      const values = new Set([0, training.cap, spread[stat] - 1, spread[stat] + 1, range?.min - 1, range?.max + 1]);
      for (const v of values) {
        if (!(v >= 0 && v <= training.cap) || v === spread[stat]) continue;
        const evs = { ...spread, [stat]: v };
        let spare = training.budget - Object.values(evs).reduce((a, b) => a + b);
        for (const other of STAT_IDS) {
          if (other === stat || spare >= 0) continue;
          const n = Math.min(evs[other], -spare);
          evs[other] -= n;
          spare += n;
        }
        add('spread', { evs });
      }
      if (training.evs) for (const iv of [0, training.ivCap]) {
        if (iv !== (real.ivs?.[stat] ?? training.ivCap)) add('IV', { ivs: { ...TeamValidator.fillStats(real.ivs || {}, 31), [stat]: iv } });
      }
    }
    for (const ability of Object.values(dex.species.get(real.species).abilities)) {
      if (toID(ability) !== toID(real.ability)) add('ability', { ability });
    }
    if (training.tera) for (const t of dex.types.all()) if (t.exists && t.name !== real.teraType) add('Tera', { teraType: t.name });
    const itemPool = dex.items.all().filter(item => item.exists && item.gen <= dex.gen &&
      toID(item.id) !== toID(real.item) && !validator.checkItem({ ...real, item: item.name }, item, {}));
    for (const item of itemPool) add('item', { item: item.name });
    if (real.item) add('item', { item: '' });
    const pool = [...replayMovePool(dex, formatid, dex.species.get(real.species).id)];
    const moves = new Set([...real.moves, ...shownMoves(initial)].map(m => dex.moves.get(m).id));
    const offset = order(p.id) % (pool.length || 1);
    const candidates = pool.slice(offset).concat(pool.slice(0, offset)).filter(m => !moves.has(m)).slice(0, 12);
    for (const [j, move] of real.moves.entries()) {
      if (shownMoves(initial).some(m => dex.moves.get(m).id === dex.moves.get(move).id)) continue;
      for (const m of candidates) add('move', { moves: real.moves.with(j, dex.moves.get(m).name) });
    }
  }
  const byField = {};
  for (const [field, list] of trials) {
    const counts = byField[field] = { tested: 0, same: 0, rejected: 0, unresolved: 0 };
    // Visit omitted values first, then an independent control if they
    // run out. No simulator verdict can be inferred from being in either list.
    for (const x of list) {
      const { p, trial, initial, read, eq } = x;
      const check = checkSet({ choices, dex, p, initial, read, real: trial, eq });
      x.rejected = !!(check.removed.length || check.misread.length);
    }
    for (const x of list.sort((a, b) => Number(b.rejected) - Number(a.rejected) || a.order - b.order)) {
      if (counts.tested >= limit) break;
      const { p, s, i, slot, trial, initial, read, eq } = x;
      const team = Teams.unpack(Teams.pack(original[s].with(slot, trial)));
      if (validator.validateTeam(team)?.length) continue;
      const real = team[slot];
      if (snapshot && outsideUsageFields(snapshot, dex, initial, real).length) continue;
      const player = { ...played.players[s], team: Teams.pack(team) };
      if (player.team === played.players[s].team) continue;
      const check = checkSet({ choices, dex, p, initial, read, real, eq });
      if (links && !linksAllow(links, new Map(teams.flatMap((side, t) =>
        side.map((set, j) => [`p${t + 1}:${j}`, fullEvs(s === t && i === j ? real.evs : set.evs)]))))) check.removed.push('link');
      const reasons = [...check.removed, ...check.misread];
      counts.tested++;
      if (reasons.length) counts.rejected++;
      const alt = await playInput(withPlayers(inputLog, played.players.with(s, player)));
      if (alt.errors.length || !verifiedReplay(observed, alt.channels[channel], false, alt.channels[-1]).match) {
        counts.unresolved++;
        continue;
      }
      counts.same++;
      if (reasons.length) bad.push({ slot: p.id, field, real, reasons });
    }
  }
  return { byField, bad };
}


// `detail` receives what the inference kept of each hidden Pokemon and its
// own account of the search, which an audit's rows leave out.
export async function gradeReplay(spec, trace = false, detail = null, budgetScale = 1) {
  const start = Date.now();
  const { file, index, span, ...fields } = spec;
  const row = { ...fields, simulator, complete: false };
  if (spec.excluded) return { ...row, result: 'EXCLUDED' };
  try {
    const { source, played, inputLog, ended, cap, battle, followed, slots, recording } = await fixture(spec);
    if (recording) row.recording = recording;
    const incompatible = recording && (!recording.asSaved || recording.problems.length > 0);
    // A replay itself tells which view it was saved from.
    const inputs = enter(source, played, played ? spec.channel : channelOf(source.lines));
    const { observed } = inputs;
    row.turns = Number(observed.findLast(l => l.startsWith('|turn|'))?.slice(6) || 0);
    row.battle = battle || fingerprint(observed);
    if (played) Object.assign(row, { ended, cap, followed, slots });
    const tail = [];
    const finish = sample();
    const inf = await inferSpreads({ ...inputs, budgetScale, onProgress(message) {
      finish(false);
      // A worker's console waits for an event loop the search seldom reaches.
      if (trace) fs.writeSync(2, `${message}\n`);
      tail.push(String(message).slice(0, 260));
      if (tail.length > 4) tail.shift();
    } });
    finish(true);
    fs.writeSync(2, 'COUNT ' + JSON.stringify(inf.census?.counts) + '\n');
    row.events = inf.work?.events;
    row.rebuildEvents = inf.census?.counts?.['rebuilds events'] ?? 0;
    row.probes = inf.work?.probes;
    row.cpu = inf.cpu;
    row.stop = inf.stop;
    row.damageLines = observed.filter(l => l.startsWith('|-damage|')).length;
    row.evidence = inf.events?.filter(e => e.cuts?.length).length || 0;
    row.unresolved = inf.checks?.filter(e => e.reason).length || 0;
    row.broken = inf.warnings?.length || 0;
    if (row.broken) row.warnings = inf.warnings.slice(0, 3);
    const control = !expandedFormat(inputs.formatid);
    let fresh = inf.built?.inputLog?.length ? await playInput(inf.built.inputLog, control) : null;
    let legal = fresh ? problems(fresh) : ['no input log'];
    if (control && fresh && inf.complete && legal.length) {
      row.rawMatch = verifiedReplay(observed, fresh.channels[inputs.channel], false, fresh.channels[-1]).match;
      row.rawProblems = legal.slice(0, 3);
      const reduced = await reduceControl(inputs, fresh, inf.built.inputLog);
      if (reduced) {
        row.reduced = true;
        fresh = reduced;
        legal = [];
      }
    }
    const check = fresh ? verifiedReplay(observed, fresh.channels[inputs.channel], true, fresh.channels[-1]) : { match: false, opening: 0 };
    row.legal = !legal.length;
    if (!row.legal) row.problems = legal.slice(0, 4);
    row.opening = check.opening;
    row.match = check.match;
    row.complete = Boolean(inf.complete && check.match && row.legal && !incompatible);
    if (!row.complete) {
      row.diff = check.diff || inf.built?.report?.diffs?.[0] || null;
      if (inf.built?.report?.diffs?.[0]?.index === -1) row.refused = inf.built.report.diffs[0];
      row.trace = tail;
    }
    const truth = played?.players.map((p, s) => gradingOrder(Teams.unpack(alignedTeam(source, p.team, s)), inputs.sets[s]));
    const witness = row.complete ? fresh.players.map(p => Teams.unpack(p.team)) : null;
    // Choice ownership can be settled after the move. Keep the log
    // itself intact for playback of each alternative.
    inputs.choices = chosenMoveLines(observed, inputs.formatid);
    const { pokemon, ...evidence } = gradeEvidence(inf, inputs, truth, witness);
    Object.assign(row, evidence);
    detail?.({ inf, pokemon });
    if (truth && spec.audit && !row.outside.length && !incompatible) {
      row.alternatives = await alternatives(inf, inputs, truth, played, inputLog, spec.audit, spec.id);
    } else if (spec.audit && !truth && witness) {
      // The public replay supplies no answer key. A different legal
      // completion can still disprove an exclusion. Keep this experiment
      // separate from the independent team and its commands.
      row.witnessAlternatives = await alternatives(inf, inputs, witness, fresh, inf.built.inputLog, spec.audit, spec.id);
    }
    row.result = incompatible ? 'INCOMPATIBLE' :
      row.alternatives?.bad.length || row.witnessAlternatives?.bad.length ||
      row.misread.length || row.removed.length || row.invalid.length ? 'REMOVED' :
      row.broken ? 'BROKEN' : row.complete ? 'PASS' : 'INCOMPLETE';
  } catch (e) {
    row.result = e.conflict ? 'INCOMPATIBLE' : e.noStart ? 'NO_START' : 'CRASH';
    if (e.conflict) row.conflict = e.conflict;
    row.error = String(e.stack || e).split('\n').slice(0, 3).join(' | ');
  }
  row.seconds = (Date.now() - start) / 1000;
  return row;
}
