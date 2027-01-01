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
function compare(log, hp, faints) {
  let turn = 0;
  const observed = new Map(),
    actual = new Map(),
    fainted = new Set(),
    issues = [],
    missed = new Set();
  const id = (side, species) => side + ' ' + toID(species);
  for (const h of hp) if (h.opening) observed.set(h.turn + ' ' + id(h.side, h.species), h);
  let cost = 0,
    checked = 0;
  for (const line of log) {
    const [, kind, who, value, extra] = line.split('|');
    if (kind === 'turn') {
      turn = Number(who);
      for (const [key, reading] of observed) {
        if (reading.turn !== turn) continue;
        const shown = actual.get(id(reading.side, reading.species));
        if (!shown) continue;
        const score = reading.value.endsWith('%') ? shown.split('/')[0] + '%' : shown;
        checked++;
        if (score !== reading.value) {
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
  return { issues, checked, cost, missed };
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
      const actual = b.log
        .slice(start)
        .filter(l => l.startsWith('|move|'))
        .map(l => l.split('|'));
      const moves = expected.filter(a => !['switch', 'replace'].includes(a.move));
      const issues = [];
      for (const [i, a] of moves.entries()) {
        const line = actual[i];
        if (
          !line ||
          !line[2].startsWith('p' + (a.side + 1)) ||
          toID(line[2].slice(5)) !== toID(a.actor) ||
          toID(line[3]) !== toID(a.move) ||
          (a.target && toID(line[4]?.slice(5)) !== toID(a.target))
        ) {
          issues.push(a.actor + ' ' + a.move + (a.target ? ' → ' + a.target : ''));
        } else matched++;
      }
      if (actual.length > moves.length) issues.push('extra move');
      if (issues.length) differences.push('Turn ' + t + ' • check ' + issues.join(', '));
      completed = t;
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
  const variants = Math.max(1, Math.min(384, Number(options.attempts) || 8));
  let best;
  const attempt = (sides, variant, pins = {}) => {
    const trial = run(format, { ...p, sides }, variant, hints, layout, pins);
    const evidence = compare(trial.log, hp || [], options.faints || []);
    const score = trial.matched * 10 + trial.completed - trial.differences.length - evidence.cost;
    if (!best || score > best.score) best = { ...trial, score, sides, evidence, variant, pins };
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
  // With the best legal teams fixed, ask Showdown about other faces of
  // draws in the mismatching turns. Retain a pin only after replaying the
  // whole sequence. No arithmetic prediction of damage or turn order.
  let budget = variants;
  options.onProgress?.('Checking HP readings against simulated rolls…');
  for (const draw of best.trace) {
    if (!budget || !best.evidence.cost) break;
    if (!best.evidence.missed.has(draw.mark) || draw.from !== ROLLS || draw.to !== -1 || draw.chance) continue;
    const before = best;
    for (const value of new Set([0, ROLLS - 1, Math.floor(ROLLS / 2), ...Array.from({ length: ROLLS }, (_, i) => i)])) {
      if (value === draw.value || !budget) continue;
      budget--;
      attempt(before.sides, before.variant, { ...before.pins, [draw.i]: value });
      if (!best.evidence.missed.has(draw.mark)) break;
    }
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
        checkedHP: best.evidence.checked,
        warnings,
        teams: best.sides.map(s => Teams.export(s)),
      },
    },
  };
}
