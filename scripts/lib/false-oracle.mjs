import { createRequire } from 'module';

import { battleLines } from './protocol.mjs';
import { BUDGET, SPAN, cloneKnowledge, containsSpread, fullEvs } from './inference/knowledge.mjs';
import { evidencePass } from './inference/evidence.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';

const require = createRequire(import.meta.url);
const { Battle, PRNG, Teams, TeamValidator } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const fixtures = require('../fixtures/false.js');
const defaultFormat = 'gen9championsvgc2026regmc';
const playerNames = ['Player 1', 'Player 2'];
const seed = '1,2,3,4';
const channel = 0;

const logOf = battle => battleLines(extractChannelMessages(battle.log.join('\n'), [channel])[channel]);

function play(formatid, packedTeams, turns, prng, observed = null) {
  const battle = new Battle({ formatid, seed, prng });
  try {
    for (const [s, team] of packedTeams.entries()) {
      battle.setPlayer(`p${s + 1}`, { name: playerNames[s], team });
    }
    for (const choices of [['team 1234', 'team 1234'], ...turns]) {
      for (const [s, choice] of choices.entries()) {
        if (!battle.sides[s].activeRequest || !battle.choose(`p${s + 1}`, choice)) return null;
      }
      if (prng && battle.prng !== prng) throw unsupported;
      if (observed && logOf(battle).some((line, i) => line !== observed[i])) return null;
    }
    return logOf(battle);
  } finally {
    battle.destroy();
  }
}

class NeedDraw {
  constructor(count) { this.count = count; }
}
const unsupported = Symbol('unsupported random draw');

// Explore an overapproximation of Showdown's RNG streams, giving each draw
// any outcome independently. A hit is a simulator witness with forced draws.
// Exhaustion rules a team out for these choices. Unknown draws or limits do
// not rule anything out.
function classify(formatid, teams, turns, observed, limit = 512) {
  const packedTeams = teams.map(team => Teams.pack(team));
  // The fixture's seed is a valid witness. Only enumerate when it misses.
  if (play(formatid, packedTeams, turns, undefined, observed)?.length === observed.length) {
    return { oracle: 'matched', runs: 1 };
  }
  const pending = [[]];
  let runs = 0;
  while (pending.length && runs < limit) {
    const draws = pending.pop();
    runs++;
    let at = 0;
    const next = count => {
      if (!Number.isSafeInteger(count) || count < 1 || count > limit) throw unsupported;
      if (count === 1) return 0;
      if (at === draws.length) throw new NeedDraw(count);
      return draws[at++];
    };
    const prng = new PRNG(seed);
    prng.random = (from, to) => {
      if (!Number.isSafeInteger(from) || (to !== undefined && !Number.isSafeInteger(to))) throw unsupported;
      if (to === undefined) return next(from);
      return from + next(to - from);
    };
    prng.randomChance = (numerator, denominator) => {
      if (numerator <= 0) return false;
      if (numerator >= denominator) return true;
      return next(2) === 0;
    };
    prng.clone = () => { throw unsupported; };
    try {
      const got = play(formatid, packedTeams, turns, prng, observed);
      if (got?.length === observed.length) return { oracle: 'matched', runs: runs + 1 };
    } catch (error) {
      if (error === unsupported) return { oracle: 'unresolved', runs: runs + 1 };
      if (!(error instanceof NeedDraw)) throw error;
      for (let i = error.count - 1; i >= 0; i--) pending.push([...draws, i]);
    }
  }
  return { oracle: pending.length ? 'unresolved' : 'excluded', runs: runs + 1 };
}

// All legal attacking allocations with the other four stats and both teams'
// other sets fixed to the fixture. Even the oracle's exclusions are scoped
// to this panel of spreads and the fixture's choices.
function checkProjection(formatid, teams, turns, observed, defender) {
  const attacker = fullEvs(teams[0][0].evs);
  const fixed = attacker.hp + attacker.def + attacker.spd + attacker.spe;
  const targets = teams[1].map((set, i) => i === 0 ? { ...set, evs: defender } : set);
  let checked = 0;
  let runs = 0;
  for (let atk = 0; atk < SPAN; atk++) {
    for (let spa = 0; spa < SPAN && fixed + atk + spa <= BUDGET; spa++) {
      const probe = { ...teams[0][0], evs: { ...attacker, atk, spa } };
      const check = classify(formatid, [[probe, ...teams[0].slice(1)], targets], turns, observed);
      checked++;
      runs += check.runs;
      if (check.oracle !== 'excluded') return { ...check, checked, runs };
    }
  }
  return { oracle: 'excluded', checked, runs };
}

export async function oracleCases(only = null) {
  const cases = [];
  for (const fixture of fixtures) {
    const {
      id, formatid = defaultFormat, teams, turns, candidates, excludedProjection, jointMatch,
      cutoffLink, excludedPair, excludedBy = 'hp', excludedSpread, drawLimit,
    } = fixture;
    if (only && !only.has(id)) continue;
    for (const team of teams) {
      const problems = TeamValidator.get(formatid).validateTeam(team.map(set => ({ ...set, evs: fullEvs(set.evs), moves: [...set.moves] })));
      if (problems) throw new Error(`${id}: ${problems.join(', ')}`);
    }
    const observed = play(formatid, teams.map(team => Teams.pack(team)), turns);
    if (!observed?.includes(`|turn|${turns.length + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
    const sets = teams.map(team => team.map(set => ({ ...set, evs: fullEvs() })));
    const options = { formatid, sets, known: [false, false], playerNames, observed, channel, threads: 1 };
    const start = process.cpuUsage();
    const inf = await inferSpreads(options);
    const cpu = process.cpuUsage(start);
    const inferenceCpuMs = Math.round((cpu.user + cpu.system) / 1000);
    const joints = indexJoints(inf.joints);
    const probes = jointMatch ? [jointMatch, ...candidates] : [...candidates];
    if (excludedPair) probes.push(excludedPair);
    if (excludedSpread) probes.push(excludedSpread);
    const played = [{}, ...probes].map(changes => {
      const spreads = new Map(teams.flatMap((team, s) => team.map((set, i) => {
        const pid = `p${s + 1}:${i}`;
        return [pid, fullEvs(changes[pid] || set.evs)];
      })));
      const candidate = teams.map((team, s) => team.map((set, i) => ({ ...set, evs: spreads.get(`p${s + 1}:${i}`) })));
      const projected = [...spreads].every(([pid, evs]) => containsSpread(inf.knowledge.get(pid), evs));
      const kept = projected && linksAllow(joints, spreads);
      const withoutLink = changes === excludedPair
        ? linksAllow(indexJoints(inf.joints.filter(j => j.stat !== excludedBy)), spreads) : undefined;
      return { changes, projected, kept, withoutLink, ...classify(formatid, candidate, turns, observed, drawLimit) };
    });
    let projection = null;
    if (excludedProjection) {
      const defender = fullEvs(excludedProjection['p2:0']);
      const unlinked = await inferSpreads({ ...options, joints: false });
      projection = {
        ...checkProjection(formatid, teams, turns, observed, defender),
        unlinked: containsSpread(unlinked.knowledge.get('p2:0'), defender),
        linked: containsSpread(inf.knowledge.get('p2:0'), defender),
      };
    }
    const projectionRegression = !!projection && (!projection.unlinked || projection.linked || projection.oracle !== 'excluded');
    let cutoffRegression = false;
    if (cutoffLink) {
      // Keep the same Pokémon and HP token while changing the effect on the
      // display. A cutoff reading of that line cannot prove the link.
      const at = observed.findIndex(line => line.startsWith(`|${cutoffLink.kind}|`));
      if (at < 0 || !inf.complete) throw new Error(`${id}: fixture needs a verified display to test the cutoff`);
      const cutoff = observed.slice(0, at + 1);
      const matching = cutoff.slice();
      cutoff[at] = cutoff[at].split('|[from]')[0] + '|[from] Wish';
      const hasLink = rows => rows.some(j => j.stat === cutoffLink.stat);
      cutoffRegression = !hasLink(inf.joints);
      const turnStart = observed.findIndex(line => line === '|turn|1') + 1;
      for (const partial of [cutoff, matching, observed.slice(0, turnStart)]) {
        const pass = await evidencePass({
          inputLog: inf.built.inputLog, observed: partial, channel, knowledge: cloneKnowledge(inf.knowledge),
          cache: new Map(), joints: true,
        });
        cutoffRegression ||= hasLink(pass.joints);
      }
    }
    const pair = excludedPair && played.find(probe => probe.changes === excludedPair);
    const excludedPairRegression = !!pair && !(pair.projected && pair.withoutLink && !pair.kept && pair.oracle === 'excluded');
    const spread = excludedSpread && played.find(probe => probe.changes === excludedSpread);
    const excludedSpreadRegression = !!spread && (spread.projected || spread.oracle !== 'excluded');
    const jointMatchRegression = !!jointMatch && (played[1].oracle !== 'matched' || !played[1].kept);
    cases.push({
      id, inferenceCpuMs, complete: inf.complete, work: inf.work, played, projection, projectionRegression, jointMatchRegression, cutoffRegression, excludedPairRegression, excludedSpreadRegression,
      pokemon: inf.pokemon.filter(p => p.seen).map(({ id, species, spreads }) => ({ id, species, spreads })),
    });
  }
  return cases;
}
