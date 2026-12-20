/** The same blind grade for each format, including the Reg M-D control.
 * Truth is consulted in a separate pass. No guesses, saved dice or search
 * outcomes from the generator are supplied to the inference. */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { battleLines } from './protocol.mjs';
import { expandedFormat } from './formats.mjs';
import { alignedTeam, chosenMovesMissing, playerOptionsFromInputLog, replaySource, setsFromLog } from './replay-source.mjs';
import { hash, readRows } from './replay-corpus.mjs';
import { verifiedReplay } from './reconstruct.mjs';
import { mimicRecipe, playMimic, readIntents, usageSpreads } from './mimic.mjs';
import { playFuzz } from './fuzz.mjs';
import { plantRecipe, PLANT_DATE } from './replay-plants.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { fullEvs, containsSpread, STAT_IDS } from './inference/knowledge.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';
import { closedUsageFor, outsideUsageFields } from './inference/usage.mjs';
import { trainingFor } from './replay-teams.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Dex, Teams, TeamValidator, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const simulator = require('../../package.json').dependencies['pokemon-showdown'].split('#').at(-1);
const fingerprint = lines => hash(battleLines(lines).join('\n'));
const ids = ['p1', 'p2'];

export async function playInput(inputLog) {
  const stream = new BattleStream({ keepAlive: true });
  const errors = [];
  const drain = (async () => {
    for await (const chunk of stream) {
      for (const line of String(chunk).split('\n')) if (line.startsWith('|error|')) errors.push(line);
    }
  })();
  try {
    for (const line of inputLog) if (line.startsWith('>')) await stream.write(line.trimEnd());
    const raw = stream.battle.log.join('\n');
    const channels = extractChannelMessages(raw, [-1, 0, 1, 2]);
    return { channels, players: playerOptionsFromInputLog(inputLog), errors, formatid: stream.battle.format.id };
  } finally { stream.destroy(); await drain; }
}

function problems({ players, formatid, errors }) {
  const validator = TeamValidator.get(formatid);
  return errors.concat(ids.flatMap((id, i) => {
    if (!players[i]?.team) return [id + ' missing team'];
    return validator.validateTeam(Teams.unpack(players[i].team)) || [];
  }));
}

export function sourceGame(spec) {
  const row = spec.index == null ? JSON.parse(fs.readFileSync(spec.file, 'utf8')) : readRows(spec.file)[spec.index];
  if (row.id !== spec.id || hash(row.log) !== spec.sha256) throw new Error('source changed since selection');
  const source = replaySource(row);
  if (source.formatid !== spec.format.replace(/bo3$/, '')) throw new Error(`unexpected tier ${source.formatid}`);
  return source;
}

export async function fixture(spec) {
  const formatid = spec.format.replace(/bo3$/, '');
  const source = spec.file ? sourceGame(spec) : { formatid, usageFormat: spec.format, battleDate: PLANT_DATE };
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
    played, ended: game.ended, cap: recipe.cap, followed: game.followed, slots: game.slots, battle: fingerprint(played.channels[-1]),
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

const includes = (values, value) => values.some(v => toID(v) === toID(value));

/** Check what the log reader attributed separately from what a completion
 * has to assume. A guessed move, ability or species isn't a conclusion. */
function checkSet({ observed, dex, p, initial, read, real, eq }) {
  const misread = [], removed = [];
  const evs = fullEvs(real.evs);
  const unresolved = initial.boxes?.species === 'assumed';
  if (!p.contains(evs, real.nature, real.ivs)) removed.push('spread/nature/IVs');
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
  for (const move of chosenMovesMissing(observed, p.side, real, read, dex, initial)) misread.push(`move ${move}`);
  return { misread, removed };
}

function gradeEvidence(inf, inputs, truth, witness) {
  const { formatid, battleDate, usageFormat, observed, channel, known, sets } = inputs;
  const dex = Dex.forFormat(formatid);
  const snapshot = channel && closedUsageFor(formatid, battleDate, usageFormat);
  const { cap } = trainingFor(formatid);
  const missing = [], removed = [], misread = [], outside = [], invalid = [];
  const stats = {
    slots: 0, seen: 0, narrower: 0, bits: 0, exact: 0, bounded: 0,
    items: 0, abilities: 0, itemFixed: 0, abilityFixed: 0, natureFixed: 0, movesRead: 0,
  };
  const hidden = inf.pokemon.filter(p => !p.known);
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
      if (truth) {
        const check = checkSet({ observed, dex, p, initial, read, real, eq });
        misread.push(...check.misread.map(f => `${id} ${real.species} ${f}`));
        removed.push(...check.removed.map(f => `${id} ${real.species} ${f}`));
        if (snapshot) outside.push(...outsideUsageFields(snapshot, dex, initial, real).map(f => `${id} ${f}`));
      }
      if (witness) {
        const trial = witness[s]?.[i];
        if (!trial || !p.contains(fullEvs(trial.evs), trial.nature, trial.ivs)) invalid.push(id);
      }
      if (!p.seen) continue;
      stats.seen++;
      if (p.from > p.spreads) stats.narrower++;
      if (p.from && p.spreads) stats.bits += Math.log2(p.from / p.spreads);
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
      stats.movesRead += initial.moves.filter(m => !initial.boxes?.assumedMoves?.includes(m)).length;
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
  return {
    stats, misread, outside, invalid, removed: outside.length ? [] : removed,
    ...(outside.length && { removedOutside: removed }),
    ...(snapshot && { usage: snapshot.format + '/' + snapshot.month }),
  };
}

export async function gradeReplay(spec, trace = false) {
  const start = Date.now();
  const { file, index, ...fields } = spec;
  const row = { ...fields, simulator, complete: false };
  if (spec.excluded) return { ...row, result: 'EXCLUDED' };
  try {
    const { source, played, ended, cap, battle, followed, slots } = await fixture(spec);
    const inputs = enter(source, played, spec.channel);
    const { observed } = inputs;
    row.turns = Number(observed.findLast(l => l.startsWith('|turn|'))?.slice(6) || 0);
    row.battle = battle || fingerprint(observed);
    if (played) Object.assign(row, { ended, cap, followed, slots });
    const tail = [];
    const inf = await inferSpreads({ ...inputs, onProgress(message) {
      if (trace) console.error(message);
      tail.push(String(message).slice(0, 260));
      if (tail.length > 4) tail.shift();
    } });
    row.events = inf.work?.events;
    row.probes = inf.work?.probes;
    row.cpu = inf.cpu;
    row.stop = inf.stop;
    row.broken = inf.warnings?.length || 0;
    if (row.broken) row.warnings = inf.warnings.slice(0, 3);
    const fresh = inf.built?.inputLog?.length ? await playInput(inf.built.inputLog) : null;
    const legal = fresh ? problems(fresh) : ['no input log'];
    const check = fresh ? verifiedReplay(observed, fresh.channels[spec.channel]) : { match: false, opening: 0 };
    row.legal = !legal.length;
    if (!row.legal) row.problems = legal.slice(0, 4);
    row.opening = check.opening;
    row.match = check.match;
    row.complete = Boolean(inf.complete && check.match && row.legal);
    if (!row.complete) {
      row.diff = inf.built?.report?.diffs?.[0] || null;
      row.trace = tail;
    }
    const truth = played?.players.map((p, s) => Teams.unpack(alignedTeam(source, p.team, s)));
    const witness = row.complete ? fresh.players.map(p => Teams.unpack(p.team)) : null;
    Object.assign(row, gradeEvidence(inf, inputs, truth, witness));
    row.result = row.misread.length || row.removed.length || row.invalid.length ? 'REMOVED' :
      row.broken ? 'BROKEN' : row.complete ? 'PASS' : 'INCOMPLETE';
  } catch (e) {
    row.result = 'CRASH';
    row.error = String(e.stack || e).split('\n').slice(0, 3).join(' | ');
  }
  row.seconds = (Date.now() - start) / 1000;
  return row;
}
