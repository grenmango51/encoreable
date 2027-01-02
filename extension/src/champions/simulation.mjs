import { alignEffects, endpointErrors } from './protocol.mjs';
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
function choose(side, actions, variant, mega, notes, guesses, offsets) {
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
    const key = [side.battle.turn, side.id, index].join('/');
    const start = (offsets[key] ?? variant) % offered.length;
    const moves = chosen ? [chosen] : offered.slice(start).concat(offered.slice(0, start));
    if (!action) {
      notes.push(side.id + ' • guessed unshown choice for ' + mon.name);
      if (offered.length > 1) guesses.push({ key, count: offered.length, start });
    }
    const target = action?.target || action?.later;
    const pos = side.foe.active.findIndex(m => matches(m, target));
    const ally = side.active.findIndex(m => matches(m, target));
    const switched = target && actions.opposing.find(a => a.move === 'switch' && toID(a.target) === toID(target));
    const previous = switched ? side.foe.active.findIndex(m => matches(m, switched.actor)) : -1;
    const aim = pos >= 0 ? pos + 1 : previous >= 0 ? previous + 1 : ally >= 0 ? -ally - 1 : 0;
    // A replacement may enter after this choice but before its attack.
    // Ask Showdown about each slot, including a target absent at choice time.
    const options = [aim, 0, 1 + (variant % 2), 2 - (variant % 2), -1, -2];
    const reentry = target && actions.opposing.some(a => a.move === 'replace' && toID(a.actor) === toID(target));
    if (action && (!aim || reentry) && side.foe.active.length > 1) {
      const targetKey = key + '/target';
      guesses.push({ key: targetKey, count: 3, start: offsets[targetKey] || 0 });
      if (offsets[targetKey]) options.unshift(offsets[targetKey]);
    }
    const locs = [...new Set(options)];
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
  const discrepancies = new Map(),
    observed = new Map(),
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
        if (!shown) {
          issues.push(
            'Turn ' + turn + ' • no simulator HP for ' + reading.species + ' (' + reading.value + ' in video)',
          );
          cost += 1;
          continue;
        }
        const score = reading.value.endsWith('%')
          ? shown.split('/')[0] + '%'
          : reading.value.endsWith('/?')
            ? shown.split('/')[0] + '/?'
            : shown;
        checked++;
        if (score === reading.value) matchedHP++;
        else {
          discrepancies.set(key, {
            side: reading.side,
            species: reading.species,
            turn: turn - 1,
            earlyFaint: parseInt(shown) === 0 && parseInt(reading.value) > 0,
            error: Math.abs(parseInt(score) - parseInt(reading.value)) || 1,
          });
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
  return { discrepancies, issues, checked, matchedHP, cost, missed, chanceTurns, outcome };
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

function run(format, prepared, variant, hints, layout, pins, offsets) {
  const guesses = [];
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
              guesses,
              offsets,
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
    return { ...last, notes, differences, matched, completed, trace, guesses, offsets };
  } finally {
    b.destroy();
  }
}

export function simulate(options) {
  const { format, teams, order, timeline, hints, date, hp, layout } = options;
  const p = prepare(format, teams, order, timeline, hints, date, hp);
  if (options.forfeit && [0, 1].includes(options.winner)) p.concession = 'p' + (options.winner + 1);
  const variants = Math.max(1, Math.min(384, Number(options.attempts) || 8));
  const effects = options.effects || [];
  let best;
  const attempt = (sides, variant, pins = {}, offsets = best?.offsets || {}) => {
    const trial = run(format, { ...p, sides }, variant, hints, layout, pins, offsets);
    const evidence = compare(trial.log, hp || [], options.faints || [], options.critical || [], options.winner);
    const alignment = alignEffects(trial.log, effects);
    for (const [i, index] of alignment.entries()) {
      if (index !== null) continue;
      const e = effects[i];
      if (e.alternatives.some(a => a.kinds?.includes('-crit') || a.kinds?.includes('faint'))) continue;
      evidence.cost += 0.18;
      if (e.turn) evidence.chanceTurns.add(e.turn);
    }
    const score = trial.matched * 10 + trial.completed - trial.differences.length - evidence.cost;
    const candidate = { ...trial, alignment, score, sides, evidence, variant, pins };
    if (
      !best ||
      score > best.score ||
      (score === best.score && Object.keys(pins).length < Object.keys(best.pins).length)
    )
      best = candidate;
    return candidate;
  };
  // The missing effect may itself change which moves execute. Try a
  // different outcome while the alternative team is still available.
  let redraws = Math.floor(variants / 2);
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
    const tested = attempt(sampled, i);
    if (redraws && variants >= 96 && tested.differences.length && best.differences.length) {
      const turns = new Set(
        effects.flatMap((e, j) =>
          tested.alignment[j] === null && e.alternatives.some(a => a.kinds?.includes('-miss')) ? [e.turn] : [],
        ),
      );
      for (const d of tested.trace) {
        if (!redraws || !best.differences.length) break;
        if (!turns.has(d.mark) || !d.chance || d.chanceNum <= 0 || d.chanceNum >= d.from || d.value >= d.chanceNum)
          continue;
        attempt(sampled, i, { [d.i]: d.chanceNum });
        redraws--;
      }
    }
    if (!best.differences.length && !best.evidence.cost) break;
  }
  // The missing choices do not have to take the same menu position on
  // every turn. A legal selection can be interrupted before it is shown.
  function fitChoices() {
    if (variants >= 24 && (best.differences.length || best.alignment.includes(null))) {
      let left = Math.min(variants, 64);
      for (const { key, count, start } of best.guesses) {
        const base = best;
        for (let i = 0; i < count && left && (best.differences.length || best.alignment.includes(null)); i++) {
          if (i === start) continue;
          left--;
          attempt(base.sides, base.variant, base.pins, { ...base.offsets, [key]: i });
        }
      }
    }
  }
  // Fit targets before adjusting HP. Otherwise the search could be
  // comparing two different recipients for the entire roll search.
  if (best.differences.length) fitChoices();
  // Unexplained entry effects can distinguish abilities even if the
  // popup was covered. Test only unknown abilities on a legal team.
  if (variants >= 24 && effects.some((e, i) => !e.turn && best.alignment[i] === null)) {
    for (const [side, order] of p.selected.entries())
      for (const number of order.slice(0, 2)) {
        const slot = +number - 1;
        for (const ability of p.abilityTrials[side][slot] || []) {
          const trial = [...best.sides];
          const changed = trial[side].map((s, i) => (i === slot ? { ...s, ability } : s));
          const valid = checkedTeam(format, changed, 'ability trial', { trial: true });
          if (!valid) continue;
          trial[side] = valid;
          attempt(trial, best.variant, best.pins);
        }
      }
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
          // A single seed can obscure a viable order. Try the same
          // change on a small sample of other legal teams and seeds.
          if (variants >= 384 && best.differences.length) {
            for (let seed = 1; seed <= 12; seed++) {
              const sampled = trialTeams(format, p, seed);
              const other = sampled[side].map((s, i) => (i === slot ? { ...s, ...row } : s));
              const v = checkedTeam(format, other, 'order trial', { trial: true });
              if (v) {
                const next = [...sampled];
                next[side] = v;
                attempt(next, seed);
              }
            }
          }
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
  // The simulator can miss twice in a turn with only one observed
  // miss. Changing the first draw shifts the draw for the second
  // action. Replay its new trace before trying to restore that line.
  if (variants >= 96 && best.evidence.missed.size) {
    const base = best;
    const matched = new Set(base.alignment);
    const turns = new Set();
    let turn = 0;
    for (const [i, line] of base.log.entries()) {
      if (line.startsWith('|turn|')) turn = Number(line.split('|')[2]);
      if (line.startsWith('|-miss|') && !matched.has(i) && base.evidence.missed.has(turn)) turns.add(turn);
    }
    let left = Math.min(variants, 96);
    for (const d of base.trace) {
      if (!left || !turns.has(d.mark) || !d.chance || !d.chanceNum || d.value < d.chanceNum) continue;
      const prefix = Object.fromEntries(Object.entries(base.pins).filter(([i]) => Number(i) < d.i));
      prefix[d.i] = 0;
      const first = attempt(base.sides, base.variant, prefix, base.offsets);
      left--;
      const lost = effects.some(
        (e, i) =>
          e.turn === d.mark &&
          base.alignment[i] !== null &&
          first.alignment[i] === null &&
          e.alternatives.some(a => a.kinds?.includes('-miss')),
      );
      if (!lost) continue;
      for (const next of first.trace) {
        if (
          !left ||
          next.i <= d.i ||
          next.mark !== d.mark ||
          !next.chance ||
          next.value >= next.chanceNum ||
          next.chanceNum >= next.from
        )
          continue;
        attempt(base.sides, base.variant, { ...prefix, [next.i]: next.chanceNum }, base.offsets);
        left--;
      }
    }
  }
  // A change of set can repair an HP or effect discrepancy while keeping the move
  // sequence. Hold the seed and already chosen outcomes steady for each test.
  if (variants >= 384 && (best.evidence.missed.size || best.alignment.includes(null))) {
    options.onProgress?.('Comparing HP and effects across legal spreads…');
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
  // An item activation or other missing effect can distinguish draws
  // even when there is no later HP display to compare.
  if (variants >= 96 && best.alignment.includes(null)) {
    let left = Math.min(variants, 96);
    for (const draw of best.trace) {
      if (!left || !best.alignment.includes(null)) break;
      if (draw.from !== ROLLS || draw.to !== -1 || draw.chance) continue;
      if (!effects.some((e, i) => e.turn === draw.mark && best.alignment[i] === null)) continue;
      for (const value of [0, ROLLS - 1]) {
        if (value === draw.value || !left) continue;
        attempt(best.sides, best.variant, { ...best.pins, [draw.i]: value });
        left--;
      }
    }
  }
  const needsTraining = () =>
    best.evidence.missed.size ||
    effects.some(
      (e, i) => best.alignment[i] === null && e.alternatives.some(a => a.stat || a.kinds?.includes('-enditem')),
    );
  if (variants >= 384 && needsTraining()) {
    // Search neighbours of a guessed set. Never edit supplied training or
    // change the HP investment selected from a player's numeric display.
    const keys = ['atk', 'spa', 'def', 'spd', 'spe'];
    let budget = variants;
    for (const step of [16, 8, 4, 2, 1]) {
      if (!needsTraining() || !budget) break;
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
  // Fit a sequence of readings for the same recipient. A different spread
  // can need several different draws before it improves the whole battle.
  // Keep the intermediate candidate local and grade every trial globally.
  function fitSequence(onlyEarlyFaints = false) {
    options.onProgress?.('Refitting HP across successive hits…');
    let remaining = onlyEarlyFaints ? variants : 6 * variants;
    const start = best;
    const visited = new Set();
    for (const { side, species, earlyFaint, turn } of start.evidence.discrepancies.values()) {
      if (onlyEarlyFaints && !earlyFaint) continue;
      if (!remaining || visited.has(side + species)) continue;
      let budget = Math.min(remaining, 4 * variants);
      const initial = budget;
      visited.add(side + species);
      const baseTrial = best;
      const slot = baseTrial.sides[side].findIndex(s => toID(s.name || s.species) === toID(species));
      if (slot < 0) continue;
      const original = baseTrial.sides[side][slot];
      const changes = [original.evs];
      const canChangeHP = !hp?.some(
        h => h.side === side && h.species === species && h.value.includes('/') && !h.value.endsWith('/?'),
      );
      if (p.speedTrials[side][slot]) {
        for (const step of [4, 8, 6, 10, 2, 12, 16, 1, 24, 32]) {
          for (const from of [...(canChangeHP ? ['hp'] : []), 'def', 'spd', 'spe', 'atk', 'spa']) {
            const evs = original.evs;
            if (!(evs[from] >= step)) continue;
            for (const to of ['def', 'spd', ...(canChangeHP ? ['hp'] : []), 'spe']) {
              if (to !== from && (evs[to] || 0) + step <= p.training.cap)
                changes.push({ ...evs, [from]: evs[from] - step, [to]: (evs[to] || 0) + step });
            }
          }
        }
      }
      const histories = new Set();
      // Keeping a Pokémon on the field changes the next request, so the
      // next turn's draws can shift. Restore its observed actions before
      // discarding a spread for losing a move after the early knockout.
      let retries = onlyEarlyFaints ? 96 : 0;
      const nextTurn = turn + 1;
      for (const evs of changes) {
        if (!budget || ![...best.evidence.discrepancies.values()].some(d => d.side === side && d.species === species))
          break;
        const sides = [...baseTrial.sides];
        sides[side] = checkedTeam(
          format,
          sides[side].map((s, i) => (i === slot ? { ...s, evs } : s)),
          'HP sequence',
          { trial: true },
        );
        if (!sides[side]) continue;
        budget--;
        let current = attempt(sides, baseTrial.variant, baseTrial.pins);
        if (
          retries &&
          current.completed >= nextTurn &&
          !current.evidence.discrepancies.get(nextTurn + ' ' + side + ' ' + toID(species))?.earlyFaint
        ) {
          const base = current;
          for (const draw of base.trace) {
            if (
              !retries ||
              draw.mark !== nextTurn ||
              !draw.chance ||
              !(draw.chanceNum > 0 && draw.chanceNum < draw.from)
            )
              continue;
            const value = draw.value < draw.chanceNum ? draw.chanceNum : 0;
            const trial = attempt(sides, base.variant, { ...base.pins, [draw.i]: value }, base.offsets);
            retries--;
            if (trial.score > current.score) current = trial;
          }
        }
        if (current.matched < start.matched || current.completed < start.completed) continue;
        const key = current.debug
          .split('\n')
          .filter(l => /^\|-(damage|heal|sethp)\|/.test(l) && l.includes(': ' + species + '|'))
          .join('\n');
        if (histories.has(key)) continue;
        histories.add(key);
        for (const t of new Set(
          hp
            .filter(h => h.opening && h.side === side && h.species === species)
            .map(h => h.turn)
            .sort((a, b) => a - b),
        )) {
          const id = t + ' ' + side + ' ' + toID(species);
          const d = current.evidence.discrepancies.get(id);
          if (!d) continue;
          if (!budget) break;
          for (const draw of current.trace) {
            if (!budget || draw.mark !== d.turn || draw.from !== ROLLS || draw.to !== -1 || draw.chance) continue;
            const base = current;
            const error = x => x.evidence.discrepancies.get(id)?.error || 0;
            for (const value of new Set([
              0,
              ROLLS - 1,
              Math.floor(ROLLS / 2),
              ...Array.from({ length: ROLLS }, (_, i) => i),
            ])) {
              if (!budget || !error(current)) break;
              if (value === draw.value) continue;
              budget--;
              const next = attempt(base.sides, base.variant, { ...base.pins, [draw.i]: value });
              if (
                next.completed >= base.completed &&
                next.matched >= base.matched &&
                next.evidence.checked >= base.evidence.checked &&
                (error(next) < error(current) || (error(next) === error(current) && next.score > current.score))
              )
                current = next;
              if ((value === 0 || value === ROLLS - 1) && error(next) === error(base)) break;
            }
            if (!error(current)) break;
          }
        }
      }
      remaining -= initial - budget;
    }
  }
  if (variants >= 96 && best.evidence.discrepancies.size) fitSequence();
  if (variants >= 384 && best.evidence.missed.size) fitRolls(variants);
  // Opening HP can hide which of two hits did how much. Refine the
  // intermediate displays only among equally good or better histories.
  const endpoints = options.endpoints || [];
  function compareEndpoints(candidate) {
    const values = endpointErrors(candidate.log, endpoints);
    const cost = values.reduce(
      (sum, v, i) =>
        sum +
        (v === null
          ? 1
          : v === endpoints[i].value
            ? 0
            : Math.min(1, 0.2 + Math.abs(parseInt(v) - parseInt(endpoints[i].value)) / 20)),
      0,
    );
    return { values, cost };
  }
  let mid = compareEndpoints(best);
  if (variants >= 24 && mid.cost) {
    options.onProgress?.('Checking HP between moves…');
    const roll = d => d.from === ROLLS && d.to === -1 && !d.chance;
    // Keep distinct earlier displays, then repair the most promising
    // prefixes first. One bad read should not spend the entire budget.
    const turns = [...new Set(endpoints.map(c => c.turn))];
    let total = 2 * variants;
    for (const turn of turns) {
      if (!endpoints.some((c, i) => c.turn === turn && mid.values[i] !== c.value)) continue;
      let left = Math.min(variants, total);
      const pending = endpoints.flatMap((e, i) => (e.turn === turn && e.value !== mid.values[i] ? [i] : []));
      for (const index of pending) {
        if (!left || mid.values[index] === endpoints[index].value) continue;
        const before = best;
        const tried = new Set();
        const prefixes = [];
        function probe(base, draw, v) {
          const prior = best;
          total--;
          left--;
          const x = attempt(base.sides, base.variant, { ...base.pins, [draw.i]: v });
          if (
            x.matched < prior.matched ||
            x.completed < prior.completed ||
            x.evidence.checked < prior.evidence.checked
          ) {
            best = prior;
            return;
          }
          const test = compareEndpoints(x);
          if (x.score > prior.score || (x.score === prior.score && test.cost < mid.cost)) {
            best = x;
            mid = test;
          } else best = prior;
          // Improving the first hit can worsen the second by the very
          // same amount. Compare the individual display before the sum.
          if (base === before && test.values[index] === endpoints[index].value && x.evidence.missed.has(turn)) {
            const key = x.debug
              .split('\n')
              .filter(l => l.startsWith('|-damage|'))
              .join('\n');
            if (!tried.has(key)) prefixes.push({ x, after: draw.i });
            tried.add(key);
          }
        }
        const done = () => !left || mid.values[index] === endpoints[index].value;
        for (const draw of before.trace) {
          if (done()) break;
          if (!roll(draw) || draw.mark !== turn) continue;
          for (let v = 0; v < ROLLS && !done(); v++) if (v !== draw.value) probe(before, draw, v);
        }
        for (const { x, after } of prefixes) {
          for (const other of x.trace) {
            if (done()) break;
            if (other.i <= after || other.mark !== turn || !roll(other)) continue;
            for (let n = 0; n < ROLLS && !done(); n++) if (n !== other.value) probe(x, other, n);
          }
        }
      }
    }
  }
  fitChoices();
  if (variants >= 96 && best.differences.length) {
    // An assumed item can make the observed order impossible for every
    // spread tried above. Let Showdown test a legal empty slot as well.
    options.onProgress?.('Checking guessed items against the move order…');
    const before = best;
    const misses = new Set(effects.filter(e => e.alternatives.some(a => a.kinds?.includes('-miss'))).map(e => e.turn));
    let retries = Math.min(variants / 4, 64);
    for (const [side, order] of p.selected.entries())
      for (const number of order) {
        const slot = Number(number) - 1;
        if (!p.itemTrials[side][slot] || !best.differences.length) continue;
        const base = best;
        for (const row of [{}, ...(p.speedTrials[side][slot] || [])]) {
          const trial = [...base.sides];
          const changed = trial[side].map((s, i) => (i === slot ? { ...s, ...row, item: '' } : s));
          const valid = checkedTeam(format, changed, 'item trial', { trial: true });
          if (!valid) continue;
          trial[side] = valid;
          const tried = attempt(trial, base.variant, base.pins, base.offsets);
          for (const d of tried.trace) {
            if (!misses.has(d.mark) || !d.chance || !(d.value < d.chanceNum && d.chanceNum < d.from)) continue;
            if (retries <= 0) break;
            retries--;
            attempt(trial, base.variant, { ...base.pins, [d.i]: d.chanceNum }, base.offsets);
          }
        }
      }
    if (best !== before) fitRolls(64);
  }
  if (variants >= 384 && (best.differences.length || best.alignment.includes(null))) {
    // When an early miss changes who survives, later pins no longer refer
    // to the same draws. Revisit the outcome with a range of legal spreads
    // while keeping the targets we found. Score the entire battle as usual.
    const missing = new Set(
      effects.flatMap((e, i) =>
        best.alignment[i] === null && e.alternatives.some(a => a.kinds?.includes('-miss') || a.kinds?.includes('-crit'))
          ? [e.turn]
          : [],
      ),
    );
    const base = best;
    if (missing.size || base.differences.length) {
      const empty = base.sides.map(
        (team, side) =>
          checkedTeam(
            format,
            team.map((s, i) => (p.itemTrials[side][i] ? { ...s, item: '' } : s)),
            'item alternatives',
            { trial: true },
          ) || team,
      );
      let left = variants;
      // Changing one early chance can shift every later draw. Keep the
      // earlier choices and test fresh suffixes using the same sets, so
      // the search does not need to discover those choices a second time.
      const recovered = (trial, turn) =>
        trial.alignment.some((x, i) => x !== null && base.alignment[i] === null && effects[i].turn === turn);
      for (const d of base.trace) {
        if (!left) break;
        if (!missing.has(d.mark) || !d.chance || !(d.chanceNum > 0 && d.chanceNum < d.from)) continue;
        const prefix = Object.fromEntries(Object.entries(base.pins).filter(([i]) => Number(i) < d.i));
        prefix[d.i] = d.value < d.chanceNum ? d.chanceNum : 0;
        left--;
        const first = attempt(base.sides, base.variant, prefix, base.offsets);
        if (!recovered(first, d.mark)) continue;
        const turn = Number(/^Turn (\d+)/.exec(first.differences[0])?.[1]);
        if (turn > d.mark) {
          for (const guess of first.guesses) {
            const t = Number(guess.key.split('/')[0]);
            if (t <= d.mark || t > turn) continue;
            for (let i = 0; i < guess.count && left > 0; i++)
              if (i !== guess.start) {
                left--;
                attempt(base.sides, base.variant, prefix, { ...base.offsets, [guess.key]: i });
              }
          }
        }
        for (let j = 1; left > 0 && j <= 48; j++) {
          left--;
          const trial = attempt(base.sides, j, prefix, base.offsets);
          const issue = Number(/^Turn (\d+)/.exec(trial.differences[0])?.[1]);
          if (issue <= d.mark || !issue || !recovered(trial, d.mark)) continue;
          // A copied prefix may leave an expected knockout unresolved.
          // Ask Showdown about the other end of each discrete draw.
          for (const r of trial.trace) {
            if (!left || r.mark !== issue || r.to !== -1 || r.from < 2 || r.chance) continue;
            left--;
            attempt(base.sides, j, { ...prefix, [r.i]: r.value === r.from - 1 ? 0 : r.from - 1 }, base.offsets);
          }
        }
      }
      for (let j = 1; left > 0 && j <= 128 && (best.differences.length || best.alignment.includes(null)); j++) {
        const sides = trialTeams(format, { ...p, sides: j % 2 ? empty : base.sides }, j);
        const first = attempt(sides, j, {}, base.offsets);
        left--;
        for (const d of first.trace) {
          if (!left || !missing.has(d.mark) || !d.chance || !(d.chanceNum > 0 && d.chanceNum < d.from)) continue;
          if (
            !effects.some(
              (e, i) =>
                e.turn === d.mark &&
                first.alignment[i] === null &&
                e.alternatives.some(a => a.kinds?.includes(d.value < d.chanceNum ? '-miss' : '-crit')),
            )
          )
            continue;
          left--;
          attempt(sides, j, { [d.i]: d.value < d.chanceNum ? d.chanceNum : 0 }, base.offsets);
        }
      }
      if (best !== base) {
        fitChoices();
        fitRolls(96);
      }
    }
  }
  if (variants >= 96 && best.differences.length && best.evidence.missed.size) {
    // A secondary effect can change an HP display after the move and
    // cause a different replacement request. Some simulator draws are
    // discrete samples without a chance threshold in the trace.
    const before = best;
    const divergence = trial => Number(/^Turn (\d+)/.exec(trial.differences[0])?.[1]) || Infinity;
    let left = 64;
    let suffixes = 48,
      retargets = 48;
    for (const d of before.trace) {
      if (!left || !before.evidence.missed.has(d.mark) || d.chance || d.from < 2 || d.to !== -1) continue;
      for (const value of [d.from - 1, 0])
        if (left && value !== d.value) {
          left--;
          const prefix = Object.fromEntries(Object.entries(before.pins).filter(([i]) => Number(i) < d.i));
          const tried = attempt(before.sides, before.variant, { ...prefix, [d.i]: value }, before.offsets);
          // Keep the repaired prefix even when its later draw indices
          // changed and the complete replay temporarily scores worse.
          if (suffixes && d.i < 96 && divergence(tried) > divergence(before) && tried.differences.length) {
            const pins = Object.fromEntries(
              tried.trace.filter(x => x.i <= d.i && x.from >= 1 && x.to === -1).map(x => [x.i, x.value]),
            );
            const unresolved = () =>
              best.differences.length || (options.winner != null && best.evidence.outcome !== options.winner);
            for (let j = 1; j <= 24 && suffixes && unresolved(); j++, suffixes--) {
              const next = attempt(before.sides, j, pins, before.offsets);
              const issue = divergence(next);
              if (!retargets || !Number.isFinite(issue) || issue <= divergence(before)) continue;
              // A new occupant can make a previously guessed target wrong.
              // Only reconsider choices absent from the source.
              for (const guess of next.guesses) {
                if (!guess.key.startsWith(issue + '/') || !guess.key.endsWith('/target')) continue;
                for (let i = 0; i < guess.count && retargets; i++) {
                  if (i === guess.start) continue;
                  retargets--;
                  attempt(before.sides, j, pins, { ...before.offsets, [guess.key]: i });
                }
              }
            }
          }
        }
    }
    if (before !== best) {
      fitChoices();
      // The corrected continuation has its own accuracy and critical
      // draws. Recheck them against the HP, faint and result observations.
      for (let pass = 0; pass < 2; pass++) {
        const start = best;
        for (const draw of start.trace) {
          if (!left || !draw.chance || !(draw.chanceNum > 0 && draw.chanceNum < draw.from)) continue;
          if (!start.evidence.chanceTurns.has(draw.mark) && !start.evidence.missed.has(draw.mark)) continue;
          left--;
          attempt(
            start.sides,
            start.variant,
            { ...start.pins, [draw.i]: draw.value < draw.chanceNum ? draw.chanceNum : 0 },
            start.offsets,
          );
        }
        if (start === best) break;
      }
      fitRolls(96);
    }
  }
  // The guessed item and a choice that never appeared on screen
  // can be wrong together. Revisit both at the first differing turn.
  // Usage supplies candidates only. Validate the whole team and replay
  // from the beginning so an earlier turn cannot silently change.
  if (variants >= 24 && best.differences.length) {
    const base = best;
    const turn = Number(/^Turn (\d+)/.exec(base.differences[0])?.[1]);
    const hidden = base.guesses.filter(g => g.key.startsWith(turn + '/') && g.key.split('/').length === 3);
    const trials = [];
    for (const [side, order] of p.selected.entries()) {
      for (const number of order) {
        const slot = Number(number) - 1;
        const items = p.itemTrials[side][slot] || [];
        for (const [index, item] of items.entries()) trials.push({ side, slot, index, item });
      }
    }
    let left = Math.min(variants, 160);
    for (const { side, slot, item } of trials.sort((a, b) => a.index - b.index)) {
      if (!left || !best.differences.length) break;
      const trial = [...base.sides];
      const changed = trial[side].map((s, i) => (i === slot ? { ...s, item } : s));
      const valid = checkedTeam(format, changed, 'item trial', { trial: true });
      if (!valid) continue;
      trial[side] = valid;
      attempt(trial, base.variant, base.pins, base.offsets);
      left--;
      for (const g of hidden) {
        for (let i = 0; i < g.count && left && best.differences.length; i++) {
          if (i === g.start) continue;
          attempt(trial, base.variant, base.pins, { ...base.offsets, [g.key]: i });
          left--;
        }
      }
    }
    if (best !== base) {
      fitChoices();
      fitRolls(Math.min(variants, 64));
    }
  }
  if (variants >= 384 && [...best.evidence.discrepancies.values()].some(d => d.earlyFaint)) {
    const before = best;
    fitSequence(true);
    if (before !== best) fitRolls(96);
  }
  mid = compareEndpoints(best);
  // Release redundant pins, including an outcome or draw that disappeared
  // when a later trial changed the earlier history.
  for (const key of Object.keys(best.pins)) {
    const pins = { ...best.pins };
    delete pins[key];
    const prior = best;
    attempt(best.sides, best.variant, pins);
    if (best !== prior) {
      const test = compareEndpoints(best);
      if (best.score === prior.score && test.cost > mid.cost) best = prior;
      else mid = test;
    }
  }
  const { inputLog, turns, log, matched, completed, notes, differences } = best;
  const count = p.actions.filter(a => !['switch', 'replace'].includes(a.move)).length;
  const warnings = [...p.warnings, ...notes, ...differences, ...best.evidence.issues];
  const aligned = effects.map((e, i) => {
    const line = best.alignment[i];
    if (line === null) warnings.push('At ' + e.time.toFixed(1) + 's • no matching simulator line for “' + e.text + '”');
    return { ...e, simulation: line === null ? null : log[line] };
  });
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
        endpoints: endpoints.map((c, i) => ({ ...c, simulation: mid.values[i] })),
        effects: aligned,
        matchedEffects: aligned.filter(e => e.simulation).length,
        unread: options.unread || [],
        checkedHP: best.evidence.checked,
        matchedHP: best.evidence.matchedHP,
        warnings,
        teams: best.sides.map(s => Teams.export(s)),
      },
    },
  };
}
