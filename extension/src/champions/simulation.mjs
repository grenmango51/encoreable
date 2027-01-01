import { createRequire } from 'module';
import { checkedTeam } from '../../../scripts/lib/replay-teams.mjs';
import { keepTargets, traceOn, markDraws, atLine } from '../../../scripts/lib/rng-control.mjs';
import { ROLLS } from '../../../scripts/lib/reconstruct.mjs';
import { prepare } from './model.mjs';
const { pin } = createRequire(import.meta.url)('../../../scripts/server/rng-command.js');
const { Battle, Teams, toID, PRNG } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

function matches(mon, name) {
  return mon && [mon.name, mon.species.baseSpecies, mon.set.species].some(s => toID(s) === toID(name));
}

// Let the simulator accept/reject each complete choice, including the target
// location. An absent action can be a flinch or a KO before that slot acted.
function choose(side, actions, variant, mega, notes) {
  if (!side.requestState) return;
  const forced = side.requestState === 'switch';
  const replacements = actions.filter(a => a.move === 'replace');
  const choices = side.active.map((mon, index) => {
    const req = side.activeRequest;
    if (forced ? !req.forceSwitch[index] : !mon || mon.fainted) return ['pass'];
    const action = forced ? replacements.shift() : actions.find(a => a.move !== 'replace' && matches(mon, a.actor));
    const switches = side.pokemon.slice(side.active.length).filter(m => !m.fainted);
    if (forced || action?.move === 'switch') {
      const incoming = forced ? action?.actor : action.target;
      const prefer = switches.find(m => matches(m, incoming));
      if (!prefer) notes.push(side.id + ' • check replacement');
      return [
        ...new Set(
          [prefer, ...switches]
            .filter(Boolean)
            .map(m => 'switch ' + (m.position + 1))
            .concat('pass'),
        ),
      ];
    }
    const offered = req.active[index].moves.filter(m => !m.disabled);
    const chosen = offered.find(m => m.id === toID(action?.move));
    if (action && !chosen) throw new Error(mon.name + ' was not offered ' + action.move);
    const moves = chosen
      ? [chosen]
      : offered.slice(variant % offered.length).concat(offered.slice(0, variant % offered.length));
    if (!action) notes.push(side.id + ' • guessed unshown choice for ' + mon.name);
    const target = action?.target || action?.later;
    const pos = side.foe.active.findIndex(m => matches(m, target));
    const ally = side.active.findIndex(m => matches(m, target));
    const switched = target && actions.opposing.find(a => a.move === 'switch' && toID(a.target) === toID(target));
    const previous = switched ? side.foe.active.findIndex(m => matches(m, switched.actor)) : -1;
    const aim = pos >= 0 ? pos + 1 : previous >= 0 ? previous + 1 : ally >= 0 ? -ally - 1 : 0;
    const locs = [...new Set([aim, 0, 1 + (variant % 2), 2 - (variant % 2), -1, -2])];
    const evolve = action?.mega || (!action && mega.some(name => matches(mon, name)) && req.active[index].canMegaEvo);
    return moves.flatMap(m => locs.map(loc => 'move ' + m.id + (loc ? ' ' + loc : '') + (evolve ? ' mega' : '')));
  });
  const tryChoice = (i, parts) => {
    if (i === choices.length) {
      side.clearChoice();
      return side.choose(parts.join(', ')) && side.isChoiceDone();
    }
    return choices[i].some(option => tryChoice(i + 1, [...parts, option]));
  };
  if (!tryChoice(0, [])) throw new Error(side.id + ' • ' + (side.choice.error || 'no legal choice'));
}

// The trial budget only selects a playable example. A rejected or untried
// candidate never becomes evidence about a hidden set.
function trialTeams(format, p, n) {
  if (!n || n % 5 === 1) return p.sides;
  const sample = new PRNG([15, 7823, 371, n]);
  return p.sides.map((team, i) => {
    const test = team.map((s, j) => {
      const rows = p.alternatives[i][j];
      if (!rows?.length) return s;
      const k =
        n % 5 === 2
          ? rows.reduce((best, row, k) => (row.evs.spe > rows[best].evs.spe ? k : best), 0)
          : sample.random(Math.min(rows.length, n % 2 ? 7 : rows.length));
      const spread = rows[k];
      return { ...s, evs: spread.evs, nature: spread.nature || s.nature };
    });
    return checkedTeam(format, test, 'trial', { trial: true }) || team;
  });
}

// Compare the screen at decisions to the corresponding simulator channel.
// Use only HP actually printed by Showdown. Ignore animation intermediates.
function compare(log, hp, faints, critical, winner) {
  let turn = 0,
    outcome;
  const pending = [...critical],
    chanceTurns = new Set();
  const observed = new Map(),
    actual = new Map(),
    fainted = new Set(),
    issues = [],
    missed = new Set();
  const id = (side, species) => side + ' ' + toID(species);
  for (const h of hp) if (h.opening) observed.set(h.turn + ' ' + id(h.side, h.species), h);
  let cost = 0,
    checked = 0,
    matchedHP = 0;
  for (const line of log) {
    const [, kind, who, value, extra] = line.split('|');
    if (kind === 'win') outcome = who === 'Player 1' ? 0 : 1;
    if (kind === 'turn') {
      turn = Number(who);
      for (const [key, reading] of observed) {
        if (reading.turn !== turn) continue;
        const shown = actual.get(id(reading.side, reading.species));
        if (!shown) continue;
        const score = reading.value.endsWith('%') ? shown.split('/')[0] + '%' : shown;
        checked++;
        if (score === reading.value) matchedHP++;
        else {
          missed.add(turn - 1);
          issues.push(
            'Turn ' + turn + ' • ' + reading.species + ' HP ' + reading.value + ' in video, ' + score + ' simulated',
          );
          cost += Math.min(1, Math.abs(parseInt(score) - parseInt(reading.value)) / 20 + 0.05);
        }
      }
    } else if (who && /^p[12][ab]: /.test(who)) {
      const key = id(Number(who[1]) - 1, who.slice(5));
      if (kind === 'faint') fainted.add(turn + ' ' + key);
      if (kind === '-crit') {
        const index = pending.findIndex(c => c.turn === turn && (!c.species || id(c.side, c.species) === key));
        if (index !== -1) pending.splice(index, 1);
        else {
          chanceTurns.add(turn);
          issues.push('Turn ' + turn + ' • simulated critical hit on ' + who.slice(5) + ' without a matching message');
          cost += 0.12;
        }
      }
      if (['switch', 'drag', '-damage', '-heal', '-sethp'].includes(kind)) {
        const printed = ['switch', 'drag'].includes(kind) ? extra : value;
        if (printed) actual.set(key, printed.split(' ')[0]);
      }
    }
  }
  for (const f of faints)
    if (f.turn <= turn && !fainted.has(f.turn + ' ' + id(f.side, f.species))) {
      missed.add(f.turn);
      issues.push('Turn ' + f.turn + ' • ' + f.species + ' fainted in the video only');
      cost += 4;
    }
  for (const c of pending)
    if (c.turn <= turn) {
      chanceTurns.add(c.turn);
      issues.push(
        'Turn ' + c.turn + ' • critical hit' + (c.species ? ' on ' + c.species : '') + ' read in the video only',
      );
      cost += 1;
    }
  if (winner != null && outcome !== winner) {
    issues.push(
      'The video shows Player ' +
        (winner + 1) +
        ' winning. ' +
        (outcome == null ? 'The simulation has no winner.' : 'The simulation has a different winner.'),
    );
    cost += 5;
  }
  return { issues, checked, matchedHP, cost, missed, chanceTurns, outcome };
}

// The ordinary target field can name a different slot from the [spread]
// recipients. Follow the slot occupants at the move, before any replacement.
export function protocolMoves(lines, occupants) {
  const moves = [];
  for (const line of lines) {
    const [, kind, who, value, ...args] = line.split('|');
    if (!who) continue;
    const slot = who.split(':')[0];
    if (['switch', 'drag', 'replace'].includes(kind)) occupants.set(slot, toID(who.slice(5)));
    if (kind === 'swap') {
      const other = value.includes(':')
        ? value.split(':')[0]
        : slot.slice(0, 2) + String.fromCharCode(97 + Number(value));
      const prev = occupants.get(other);
      occupants.set(other, occupants.get(slot));
      occupants.set(slot, prev);
    }
    if (kind !== 'move') continue;
    const targets = new Set([toID(args[0]?.slice(5))]);
    for (const field of args)
      if (field.startsWith('[spread] ')) {
        for (const other of field.slice(9).split(',')) if (occupants.has(other)) targets.add(occupants.get(other));
      }
    moves.push({ who, move: value, targets });
  }
  return moves;
}

function run(format, prepared, variant, hints, layout, pins = {}) {
  const { sides, selected, actions } = prepared;
  const players = sides.map((s, i) => ({ name: 'Player ' + (i + 1), team: Teams.pack(s) }));
  const b = new Battle({ formatid: format, seed: [8973, 361, 432, variant + 1], p1: players[0], p2: players[1] });
  keepTargets(b);
  const trace = traceOn(b);
  if (Object.keys(pins).length) {
    pin(
      b,
      Object.entries(pins).map(([i, n]) => [Number(i), n]),
      atLine(pins),
    );
  }
  const notes = [],
    differences = [];
  let matched = 0,
    completed = 0,
    last;
  const channel = layout === 'broadcast' ? 0 : 1;
  const view = () => extractChannelMessages(b.log.join('\n'), [channel])[channel];
  try {
    b.makeChoices(...selected.map(s => 'team ' + s));
    if (b.turn !== 1) throw new Error('Could not start team preview.');
    last = { inputLog: [...b.inputLog], turns: b.turn, log: view(), debug: b.getDebugLog() };
    const occupants = new Map();
    protocolMoves(b.log, occupants);
    const end = Math.max(0, ...actions.map(a => a.turn));
    for (let t = 1; t <= end; t++) {
      if (b.ended || b.turn !== t) {
        differences.push('The simulation stopped before turn ' + t);
        break;
      }
      const expected = actions.filter(a => a.turn === t);
      if (!expected.length) {
        differences.push('No actions for turn ' + t);
        break;
      }
      markDraws(b, t);
      const start = b.log.length;
      const turnNotes = [];
      try {
        for (let j = 0; !b.ended && b.turn === t; j++) {
          if (j > 12) throw new Error('too many replacement requests');
          const offered = expected.filter(a => a.move !== 'replace');
          if (!j && offered.some(a => !b.sides[a.side].active.some(p => matches(p, a.actor)))) {
            throw new Error('active Pokémon differ from the recording');
          }
          for (const [i, side] of b.sides.entries()) {
            const own = expected.filter(a => a.side === i);
            own.opposing = expected.filter(a => a.side !== i);
            choose(
              side,
              own,
              Math.floor(variant / 4) + i,
              hints[i].filter(h => h.mega).map(h => h.species),
              turnNotes,
            );
          }
          if (!b.allChoicesDone()) throw new Error('incomplete choices');
          b.commitChoices();
        }
      } catch (err) {
        differences.push('Turn ' + t + ' • ' + err.message);
        break;
      }
      notes.push(...turnNotes.map(x => 'Turn ' + t + ' • ' + x));
      const actual = protocolMoves(b.log.slice(start), occupants);
      const moves = expected.filter(a => !['switch', 'replace'].includes(a.move));
      const issues = [];
      for (const [i, a] of moves.entries()) {
        const line = actual[i];
        if (
          !line ||
          !line.who.startsWith('p' + (a.side + 1)) ||
          toID(line.who.slice(5)) !== toID(a.actor) ||
          toID(line.move) !== toID(a.move) ||
          (a.target && !line.targets.has(toID(a.target)))
        ) {
          issues.push(a.actor + ' ' + a.move + (a.target ? ' → ' + a.target : ''));
        } else matched++;
      }
      if (actual.length > moves.length) issues.push('extra move');
      if (issues.length) differences.push('Turn ' + t + ' • check ' + issues.join(', '));
      completed = t;
      // Only a visible concession plus its result can terminate the
      // simulation this way. A clip ending by itself proves neither.
      if (t === end && prepared.concession && !b.ended) {
        b.forceWin(prepared.concession);
        notes.push('Forfeit read in the video. Player ' + prepared.concession[1] + ' wins.');
      }
      last = { inputLog: [...b.inputLog], turns: b.turn, log: view(), debug: b.getDebugLog() };
    }
    return { ...last, notes, differences, matched, completed, trace };
  } finally {
    b.destroy();
  }
}

export function simulate(options) {
  const { format, teams, order, timeline, hints, date, hp, layout } = options;
  const p = prepare(format, teams, order, timeline, hints, date, hp);
  if (options.forfeit && [0, 1].includes(options.winner)) p.concession = 'p' + (options.winner + 1);
  const variants = Math.max(1, Math.min(384, Number(options.attempts) || 8));
  let best;
  const attempt = (sides, variant, pins = {}) => {
    const trial = run(format, { ...p, sides }, variant, hints, layout, pins);
    const evidence = compare(trial.log, hp || [], options.faints || [], options.critical || [], options.winner);
    const score = trial.matched * 10 + trial.completed - trial.differences.length - evidence.cost;
    const candidate = { ...trial, score, sides, evidence, variant, pins };
    if (
      !best ||
      score > best.score ||
      (score === best.score && Object.keys(pins).length < Object.keys(best.pins).length)
    )
      best = candidate;
    return candidate;
  };
  for (let i = 0; i < variants; i++) {
    if (i % 8 === 0) options.onProgress?.('Trying simulation ' + (i + 1) + ' of ' + variants + '…');
    const sampled = trialTeams(format, p, i);
    if (i >= 16 && i % 4 === 0) {
      // Hold the rest of a promising replay fixed while varying one
      // participant. A fresh seed as well can obscure which change helped.
      const side = Math.floor(i / 4) % 2;
      const slots = [...p.selected[side]].map(n => Number(n) - 1).filter(j => p.alternatives[side][j]?.length);
      const slot = slots.length ? slots[Math.floor(i / 8) % slots.length] : undefined;
      if (slot !== undefined) {
        const trial = best.sides.map((team, s) =>
          s === side ? team.map((mon, j) => (j === slot ? sampled[s][j] : mon)) : team,
        );
        const valid = checkedTeam(format, trial[side], 'trial', { trial: true });
        if (valid) {
          trial[side] = valid;
          attempt(trial, best.variant);
        }
      }
    }
    attempt(sampled, i);
    if (!best.differences.length && !best.evidence.cost) break;
  }
  if (variants >= 96 && best.differences.length) {
    options.onProgress?.('Checking alternative orders with Showdown…');
    const original = best;
    for (const [side, order] of p.selected.entries())
      for (const number of order) {
        const slot = Number(number) - 1;
        for (const row of p.speedTrials[side][slot] || []) {
          const trial = [...original.sides];
          const changed = trial[side].map((s, i) => (i === slot ? { ...s, ...row } : s));
          const valid = checkedTeam(format, changed, 'order trial', { trial: true });
          if (!valid) continue;
          trial[side] = valid;
          const tried = attempt(trial, original.variant);
          if (variants < 384 || !best.differences.length) continue;
          // A changed order can need a different outcome in the same turn.
          // Ask Showdown to retry it before discarding the team.
          const turns = new Set(original.differences.map(x => Number(/^Turn (\d+)/.exec(x)?.[1])));
          let left = 18;
          for (const d of tried.trace) {
            if (!turns.has(d.mark)) continue;
            const values =
              d.chance && d.chanceNum > 0 && d.chanceNum < d.from
                ? [d.value < d.chanceNum ? d.chanceNum : 0]
                : !d.chance && d.from === ROLLS && d.to === -1
                  ? [0, ROLLS - 1]
                  : [];
            for (const n of values)
              if (n !== d.value && left > 0) {
                attempt(trial, tried.variant, { [d.i]: n });
                left--;
              }
          }
        }
      }
  }
  if (variants >= 24 && best.evidence.chanceTurns.size) {
    // Only keep the alternative when Showdown reproduces a closer history.
    let left = Math.min(variants, 64);
    for (const d of best.trace) {
      if (!left || !best.evidence.chanceTurns.size) break;
      if (!best.evidence.chanceTurns.has(d.mark) || !d.chance || !(d.chanceNum > 0 && d.chanceNum < d.from)) continue;
      attempt(best.sides, best.variant, { ...best.pins, [d.i]: d.value < d.chanceNum ? d.chanceNum : 0 });
      left--;
    }
  }
  // A change of set can repair an HP discrepancy while keeping the move
  // sequence. Hold the seed and already chosen outcomes steady for each test.
  if (variants >= 384 && best.evidence.missed.size) {
    options.onProgress?.('Comparing remaining HP differences across legal spreads…');
    for (const [side, order] of p.selected.entries())
      for (const number of order) {
        const slot = Number(number) - 1;
        for (const row of p.alternatives[side][slot]?.slice(0, 16) || []) {
          const trial = [...best.sides];
          const changed = trial[side].map((s, i) =>
            i === slot ? { ...s, evs: row.evs, nature: row.nature || s.nature } : s,
          );
          const valid = checkedTeam(format, changed, 'spread trial', { trial: true });
          if (!valid) continue;
          trial[side] = valid;
          attempt(trial, best.variant, best.pins);
        }
      }
  }
  // With the best legal teams fixed, ask Showdown about other faces of
  // draws in the mismatching turns. Retain a pin only after replaying the
  // whole sequence. No arithmetic prediction of damage or turn order.
  function fitRolls(budget, earlier = false) {
    options.onProgress?.('Checking HP readings against simulated rolls…');
    const draws = earlier ? [...best.trace].reverse() : best.trace;
    for (const draw of draws) {
      if (!budget || !best.evidence.missed.size) break;
      if (draw.from !== ROLLS || draw.to !== -1 || draw.chance) continue;
      if (earlier ? draw.mark >= Math.max(...best.evidence.missed) : !best.evidence.missed.has(draw.mark)) continue;
      const before = best;
      for (const value of new Set([
        0,
        ROLLS - 1,
        Math.floor(ROLLS / 2),
        ...Array.from({ length: ROLLS }, (_, i) => i),
      ])) {
        if (value === draw.value || !budget) continue;
        budget--;
        attempt(before.sides, before.variant, { ...before.pins, [draw.i]: value });
        if (earlier ? !best.evidence.missed.size : !best.evidence.missed.has(draw.mark)) break;
      }
    }
  }
  fitRolls(variants);
  if (variants >= 384 && best.evidence.missed.size) {
    // Search neighbours of a guessed set. Never edit supplied training or
    // change the HP investment selected from a player's numeric display.
    const keys = ['atk', 'spa', 'def', 'spd', 'spe'];
    let budget = variants;
    for (const step of [16, 8, 4, 2, 1]) {
      if (!best.evidence.missed.size || !budget) break;
      options.onProgress?.('Trying nearby Stat Point allocations with Showdown…');
      const start = best;
      for (const [side, order] of p.selected.entries())
        for (const number of order) {
          const slot = Number(number) - 1;
          if (!p.speedTrials[side][slot]) continue;
          for (const from of keys)
            for (const to of keys) {
              const current = best.sides[side][slot].evs;
              if (from === to || !(current[from] >= step) || (current[to] || 0) + step > p.training.cap || !budget)
                continue;
              const evs = { ...current, [from]: current[from] - step, [to]: (current[to] || 0) + step };
              const trial = [...best.sides];
              const valid = checkedTeam(
                format,
                trial[side].map((s, i) => (i === slot ? { ...s, evs } : s)),
                'training trial',
                { trial: true },
              );
              if (!valid) continue;
              trial[side] = valid;
              budget--;
              attempt(trial, best.variant, best.pins);
            }
        }
      if (start !== best) fitRolls(60);
    }
  }
  // Two earlier results can print the same percentage and diverge much
  // later. Revisit earlier rolls even when that turn appeared to match.
  if (variants >= 384 && best.evidence.missed.size) fitRolls(variants, true);
  // Release redundant pins, including an outcome or draw that disappeared
  // when a later trial changed the earlier history.
  for (const key of Object.keys(best.pins)) {
    const pins = { ...best.pins };
    delete pins[key];
    attempt(best.sides, best.variant, pins);
  }
  const { inputLog, turns, log, matched, completed, notes, differences } = best;
  const count = p.actions.filter(a => !['switch', 'replace'].includes(a.move)).length;
  const warnings = [...p.warnings, ...notes, ...differences, ...best.evidence.issues];
  return {
    log,
    recording: {
      // The CLI compares this simulated omniscient protocol to its own
      // playback. Only the observations below came from the video.
      log: best.debug,
      inputLog,
      turns,
      format,
      p1: 'Player 1',
      p2: 'Player 2',
      champions: {
        version: 1,
        layout,
        order,
        timeline,
        hp,
        matched,
        count,
        completed,
        attempts: variants,
        pinnedDraws: Object.keys(best.pins).length,
        observedForfeit: Boolean(options.forfeit),
        observedWinner: options.winner ?? null,
        simulatedWinner: best.evidence.outcome ?? null,
        checkedHP: best.evidence.checked,
        matchedHP: best.evidence.matchedHP,
        warnings,
        teams: best.sides.map(s => Teams.export(s)),
      },
    },
  };
}
