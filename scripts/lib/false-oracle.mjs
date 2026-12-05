import { createRequire } from 'module';

import { battleLines } from './protocol.mjs';
import { BUDGET, SPAN, containsSpread, fullEvs } from './inference/knowledge.mjs';
import { inferSpreads } from './inference/infer.mjs';
import { indexJoints, linksAllow } from './inference/joints.mjs';

const require = createRequire(import.meta.url);
const { Battle, PRNG, Teams, TeamValidator } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const fixtures = require('../fixtures/false.js');
const formatid = 'gen9championsvgc2026regmc';
const playerNames = ['Player 1', 'Player 2'];
const seed = '1,2,3,4';
const channel = 0;
const limit = 512;

const logOf = battle => battleLines(extractChannelMessages(battle.log.join('\n'), [channel])[channel]);

function play(teams, turns, prng, observed = null) {
  const battle = new Battle({ formatid, seed, prng });
  try {
    for (const [s, team] of teams.entries()) {
      battle.setPlayer(`p${s + 1}`, { name: playerNames[s], team: Teams.pack(team) });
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
function classify(teams, turns, observed) {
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
      const got = play(teams, turns, prng, observed);
      if (got?.length === observed.length) return { oracle: 'matched', runs };
    } catch (error) {
      if (error === unsupported) return { oracle: 'unresolved', runs };
      if (!(error instanceof NeedDraw)) throw error;
      for (let i = error.count - 1; i >= 0; i--) pending.push([...draws, i]);
    }
  }
  return { oracle: pending.length ? 'unresolved' : 'excluded', runs };
}

// All legal attacking allocations with the other four stats and both teams'
// other sets fixed to the fixture. Even the oracle's exclusions are scoped
// to this panel of spreads and the fixture's choices.
function checkProjection(teams, turns, observed, defender) {
  const attacker = fullEvs(teams[0][0].evs);
  const fixed = attacker.hp + attacker.def + attacker.spd + attacker.spe;
  const targets = teams[1].map((set, i) => i === 0 ? { ...set, evs: defender } : set);
  let checked = 0;
  let runs = 0;
  for (let atk = 0; atk < SPAN; atk++) {
    for (let spa = 0; spa < SPAN && fixed + atk + spa <= BUDGET; spa++) {
      const probe = { ...teams[0][0], evs: { ...attacker, atk, spa } };
      const check = classify([[probe, ...teams[0].slice(1)], targets], turns, observed);
      checked++;
      runs += check.runs;
      if (check.oracle !== 'excluded') return { ...check, checked, runs };
    }
  }
  return { oracle: 'excluded', checked, runs };
}

export async function oracleCases() {
  const cases = [];
  for (const { id, teams, turns, candidates, excludedProjection, jointMatch } of fixtures) {
    for (const team of teams) {
      const problems = TeamValidator.get(formatid).validateTeam(team.map(set => ({ ...set, evs: fullEvs(set.evs), moves: [...set.moves] })));
      if (problems) throw new Error(`${id}: ${problems.join(', ')}`);
    }
    const observed = play(teams, turns);
    if (!observed?.includes(`|turn|${turns.length + 1}`)) throw new Error(`${id}: fixture did not finish its turns`);
    const sets = teams.map(team => team.map(set => ({ ...set, evs: fullEvs() })));
    const options = { formatid, sets, known: [false, false], playerNames, observed, channel, threads: 1 };
    const start = process.cpuUsage();
    const inf = await inferSpreads(options);
    const cpu = process.cpuUsage(start);
    const inferenceCpuMs = Math.round((cpu.user + cpu.system) / 1000);
    const joints = indexJoints(inf.joints);
    const probes = jointMatch ? [jointMatch, ...candidates] : candidates;
    const played = [{}, ...probes].map(changes => {
      const spreads = new Map(teams.flatMap((team, s) => team.map((set, i) => {
        const pid = `p${s + 1}:${i}`;
        return [pid, fullEvs(changes[pid] || set.evs)];
      })));
      const candidate = teams.map((team, s) => team.map((set, i) => ({ ...set, evs: spreads.get(`p${s + 1}:${i}`) })));
      const projected = [...spreads].every(([pid, evs]) => containsSpread(inf.knowledge.get(pid), evs));
      const kept = projected && linksAllow(joints, spreads);
      return { changes, projected, kept, ...classify(candidate, turns, observed) };
    });
    let projection = null;
    if (excludedProjection) {
      const defender = fullEvs(excludedProjection['p2:0']);
      const unlinked = await inferSpreads({ ...options, joints: false });
      projection = {
        ...checkProjection(teams, turns, observed, defender),
        unlinked: containsSpread(unlinked.knowledge.get('p2:0'), defender),
        linked: containsSpread(inf.knowledge.get('p2:0'), defender),
      };
    }
    const projectionRegression = !!projection && (!projection.unlinked || projection.linked || projection.oracle !== 'excluded');
    const jointMatchRegression = !!jointMatch && (played[1].oracle !== 'matched' || !played[1].kept);
    cases.push({
      id, inferenceCpuMs, complete: inf.complete, work: inf.work, played, projection, projectionRegression, jointMatchRegression,
      pokemon: inf.pokemon.filter(p => p.seen).map(({ id, species, spreads }) => ({ id, species, spreads })),
    });
  }
  return cases;
}
