/**
 * The lines of an older log as the pinned Showdown prints the same events today,
 * where that takes the lines around them. `OLD_WORDING` in protocol.mjs holds what one
 * line says differently. Every rule leaves a log of today as it is, and none adds
 * anything the older log does not tell.
 */
import { createRequire } from 'module';
import { CALLED_BACK as INTERCEPTED, HANDED_ON, dancedAlong, inTodaysWords, roomActivity } from './protocol.mjs';

const { Battle, Dex, Pokemon, toID } = createRequire(import.meta.url)('pokemon-showdown');

const NEXT_ACTION = /^\|(?:$|(?:move|switch|drag|replace|cant|turn|upkeep|faint|win|tie)(?:\||$))/;
// Some of it tells no more than the day it was played. A server can run an older version than
// that day's: one that calls a Snowscape Snow is from before 19 February 2025.
const SNOWED = Date.UTC(2025, 1, 19);
const playedBefore = (lines, date) => {
  const stamp = lines.find(line => /^\|t:\|[1-9]\d{8,}$/.test(line));
  return stamp && (Number(stamp.slice(4)) * 1000 < date || SNOWED < date && lines.some(line => /^\|-weather\|Snow(?:\||$)/.test(line)));
};
// Where the lines a Pokemon's turn to move begins with start: it can snap out of
// confusion, wake up, thaw or change its stance before the move is named.
const beforeMoving = (lines, at, user) => {
  const first = [`|-activate|${user}|confusion`, `|-end|${user}|confusion`, `|-activate|${user}|move: Attract|`,
    `|-curestatus|${user}|slp|[msg]`, `|-curestatus|${user}|frz|[msg]`, `|-curestatus|${user}|frz|[from] move: `, `|-formechange|${user}|Aegislash`, `|-prepare|${user}|Chilly Reception|[premajor]`];
  while (first.some(start => lines[at - 1]?.startsWith(start))) {
    // An immediate cure belongs to the Berry, even when its holder
    // moves next. Keep the two lines together across a delayed boost.
    if (lines[at - 1] === `|-end|${user}|confusion` && lines[at - 3] === `|-start|${user}|confusion` &&
        lines[at - 2].startsWith(`|-enditem|${user}|`) && lines[at - 2].endsWith('|[eat]')) break;
    at--;
  }
  return at;
};
const from = (lines, start, test) => {
  let end = start;
  while (end < lines.length && test(lines[end], end)) end++;
  return end;
};

// Showdown says when Pursuit catches a Pokemon on its way out, but did not around
// September 2026. A move made ahead of its turn or a refusal before
// the opponent's chosen switch puts the announcement before both
// the attempted move and any Mega Evolution that went with it.
const CAUGHT = /^\|move\|[^|]*\|Pursuit\|([^|]*)\|\[from\] ?(?:move: )?Pursuit$/;
const EVOLVED = /^\|(?:detailschange|-mega|-burst|-terastallize)\|/;
function caught(lines) {
  const told = new Set(), out = [];
  for (const [i, line] of lines.entries()) {
    if (/^\|(turn|switch)\|/.test(line)) told.clear();
    let target = CAUGHT.exec(line)?.[1];
    // Before aa17ca0fa a stopped interception could leave only
    // the refusal, followed by either a voluntary switch at the
    // start of the turn or the replacement a pivot requested.
    const selfHit = line.startsWith('|-damage|') && line.endsWith('|[from] confusion') &&
      lines[i - 1] === `|-activate|${line.split('|')[2]}|confusion`;
    if (line.startsWith('|cant|') || selfHit) {
      const next = lines[from(lines, i + 1, l => l === '|' || l.startsWith('|t:|'))];
      const slot = next?.startsWith('|switch|') && next.split('|')[2].slice(0, 3);
      if (slot && slot !== line.split('|')[2].slice(0, 3) && lines.includes('|gametype|singles') &&
          playedBefore(lines, Date.UTC(2026, 8, 12, 2, 2, 40))) {
        let j = beforeMoving(lines, i, line.split('|')[2]) - 1;
        while (EVOLVED.test(lines[j]) || lines[j] === '|' || lines[j]?.startsWith('|t:|')) j--;
        if (lines[j]?.startsWith('|turn|') && !next.includes('[from]')) {
          target = out.findLast(l => /^\|(?:switch|drag|replace)\|/.test(l) && l.split('|')[2].startsWith(slot))?.split('|')[2];
        }
        // A pivot can request its replacement before interception.
        // Match it to the last action, including the printed source.
        if (next.includes('[from]')) {
          const [, kind, who, move] = out.findLast(l => NEXT_ACTION.test(l))?.split('|') || [];
          if (kind === 'move' && who.startsWith(slot) && next.endsWith('|[from] ' + move) && Dex.moves.get(move).selfSwitch) target = who;
        }
      }
    }
    if (target && !told.has(target)) {
      const user = line.split('|')[2], since = out.findLastIndex(line => NEXT_ACTION.test(line)) + 1;
      const evolved = out.findIndex((line, i) => i >= since && EVOLVED.test(line) && line.split('|')[2] === user);
      out.splice(evolved < 0 ? beforeMoving(out, out.length, user) : evolved, 0, `|-activate|${target}|move: Pursuit`);
    }
    const pokemon = target || /^\|-activate\|([^|]*)\|move: Pursuit$/.exec(line)?.[1];
    if (pokemon) told.add(pokemon);
    out.push(line);
  }
  return out;
}

// The end of a turn used to be printed after the win that ended it as well. The limit of 1000
// turns made a battle a tie before the last of them began, and since January 2026 after it: that
// one is then a turn in which nothing happened.
const LIMIT = /^\|message\|It is turn 1000\. You have hit the turn limit!$/;
function ended(lines) {
  const won = lines.findIndex(line => /^\|(win|tie)(\||$)/.test(line));
  const over = won >= 0 && !lines.includes('|turn|1000') && lines.some(line => LIMIT.test(line));
  return won < 0 ? lines : lines.flatMap((line, i) => line === '|upkeep' && i > won ? [] : over && LIMIT.test(line) ? ['|turn|1000', line] : [line]);
}

// Chilly Reception is announced before anything else can keep its user from moving,
// since 19 March 2025.
const FIRST_PREPARED = Date.UTC(2025, 2, 20);
function prepared(lines) {
  if (!playedBefore(lines, FIRST_PREPARED) || lines.some(line => line.endsWith('|Chilly Reception|[premajor]'))) return lines;
  const out = [];
  for (const line of lines) {
    const user = !line.includes('|[from]') && /^\|(?:move|cant)\|([^|]*)\|(?:move: [^|]*\|)?Chilly Reception(?:\||$)/.exec(line)?.[1];
    if (user) {
      const at = beforeMoving(out, out.length, user);
      // The same thaw can come from the preceding hit or this action.
      if (out[at] === `|-curestatus|${user}|frz|[msg]`) out[at] += '|[unplaced]';
      out.splice(at, 0, `|-prepare|${user}|Chilly Reception|[premajor]`);
    }
    out.push(line);
  }
  return out;
}

// What the effect itself prints, but did not until the summer (the hint) and the
// autumn of 2026, and the move, the target or the user a line did not name before 2024
// to 2026.
const ALLIES = /^\|-activate\|(p[1-4])[a-d]: [^|]*\|(?:move: )?Skill Swap\|\|\|\[of\] \1[a-d]: /;
const SWAP_HINT = '|-hint|Skill Swap does not announce the abilities of the Pokémon when used between allies.';
const INHERITED = /^\|-activate\|((p[1-4])[a-d]: [^|]*)\|ability: Wandering Spirit\|([^|]+)\|/;
const ONLY_ANNOUNCES = /^onStart\((\w+)\)\s*\{\s*this\.add\(["']-ability["'],\s*\1,\s*["']([^"']+)["']\);?\s*\}$/;
const TOLD_AGAIN = /^\|-ability\|.*\|\[from\] ability: (Mummy|Lingering Aroma|Wandering Spirit)(?:\||$)/;
function announced(lines) {
  let failedAt;
  // Before 6513f4b18 an ability absorbing a hit asked about just
  // its type, missing an immunity bypass that let the move through.
  const typeOnly = playedBefore(lines, Date.UTC(2025, 4, 31, 7, 28, 46));
  let user, move, target;
  return lines.flatMap((line, i) => {
    if (line.startsWith('|move|')) [user, move, target] = line.split('|').slice(2);
    // Before 651b6fa85 the warning also printed on turns 253 and
    // 254, when the attack could still resolve two turns later.
    if (line === '|-hint|In Gen 8+, Future attacks will never resolve when used on the 255th turn or later.' &&
        move && Dex.moves.get(move).flags.futuremove && lines[i + 1] === `|-start|${user}|move: ${move}` &&
        /^\|turn\|25[34]$/.test(lines.slice(0, i).findLast(l => l.startsWith('|turn|')))) return [];
    // Before f2b3d0412 the target announced its ability in place of
    // the immunity. A copied ability has its own source tags.
    if (line === `|-ability|${target}|Good as Gold` && user !== target &&
        playedBefore(lines, Date.UTC(2022, 10, 30, 2, 57, 16))) {
      return `|-immune|${target}|[from] ability: Good as Gold`;
    }
    // Before d12b9c1e9 an already trapped user got just the zero
    // boosts. Today the refused volatile also prints a failure.
    // Some old logs omit the timestamps altogether.
    if (line.startsWith('|move|') && user === target && lines[i + 1]?.startsWith(`|-boost|${user}|`) &&
        lines[i + 1].endsWith('|0') && playedBefore(lines, Date.UTC(2026, 9, 16, 19, 30, 44)) !== false) {
      const action = Dex.moves.get(move);
      if (action.target === 'self' && action.boosts && action.volatileStatus && action.onTry && action.condition?.onStart) {
        const stats = Object.keys(action.boosts);
        if (stats.every((s, j) => lines[i + 1 + j] === `|-boost|${user}|${s}|0`) &&
            lines.slice(0, i).findLast(l => l === `|-activate|${user}|trapped` ||
              /^\|(?:switch|drag|faint|replace)\|/.test(l)) === `|-activate|${user}|trapped`) {
          failedAt = i + stats.length;
          return [`|move|${user}|${move}||[still]`];
        }
      }
    }
    if (i === failedAt) return [line, `|-fail|${user}`];
    if (line === '|-message|Sleep Clause Mod activated.' && !lines[i + 1]?.startsWith('|-hint|Sleep Clause Mod ')) {
      return [line, "|-hint|Sleep Clause Mod prevents players from putting more than one of their opponent's Pokemon to sleep at a time"];
    }
    const hit = typeOnly && /^\|-(?:resisted|supereffective|crit)\|(.+)$/.exec(line)?.[1];
    if (hit) {
      let next = i + (lines[i + 1] === `|-crit|${hit}` ? 2 : 1);
      // A spread hit announces criticals before applying damage to
      // any target. The first target's HP can precede the absorption.
      if (lines[next]?.startsWith('|-damage|')) {
        let at = i - 1;
        while (at >= 0 && !NEXT_ACTION.test(lines[at])) at--;
        const spread = lines[at]?.split('|[spread] ')[1]?.split(',') || [];
        const position = spread.indexOf(hit.slice(0, 3));
        for (let k = 0; k < position; k++) {
          if (!lines[next]?.startsWith(`|-damage|${spread[k]}: `) || lines[next].split('|').length !== 4) break;
          next++;
        }
      }
      const prefix = `|-activate|${hit}|ability: `;
      if (lines[next]?.startsWith(prefix) && lines[next + 1]?.startsWith(`|-damage|${hit}|`)) {
        const ability = Dex.abilities.get(lines[next].slice(prefix.length));
        if (ability.onEffectiveness && ability.onDamage && ability.onCriticalHit) return [];
      }
    }
    // Some versions of Gen 3 told both abilities a Skill Swap moved, in lines of their own.
    if (/^\|-(?:end)?ability\|.*\|\[from\] move: Skill Swap$/.test(line)) return [];
    if (/^\|-activate\|[^|]*\|(?:move: )?Skill Swap$/.test(line) && target) line = `${line.replace('move: ', '')}|||[of] ${target}`;
    // For a time in 2025, a Mummy was told of twice, and a swap by Wandering Spirit three times.
    const by = TOLD_AGAIN.exec(line)?.[1];
    if (by && [lines[i - 1], lines[i + 1]].some(near => near?.startsWith('|-activate|') && near.includes(`|ability: ${by}|`))) return [];
    // Before df367633b a knocked-out recipient did not announce
    // its new ability. Restore only what the swap already tells us.
    const [, heir, side, gained] = INHERITED.exec(line) || [];
    if (heir && lines.slice(0, i).findLast(line => line.startsWith(`|-damage|${heir}|`))?.split('|')[3] === '0 fnt') {
      if (ONLY_ANNOUNCES.exec(String(Dex.abilities.get(gained).onStart))?.[2] === gained) {
        return [line, `|-ability|${heir}|${gained}`];
      }
      if (gained !== 'Supreme Overlord') return [line];
      const fallen = Math.min(5, lines.slice(0, i).filter(line => line.startsWith(`|faint|${side}`)).length);
      if (fallen) return [line, `|-activate|${heir}|ability: Supreme Overlord`, `|-start|${heir}|fallen${fallen}|[silent]`];
    }
    const stays = /^\|-start\|([^|]*)\|move: No Retreat$/.exec(line)?.[1], trapped = `|-activate|${stays}|trapped`;
    if (stays && lines[i - 1] !== trapped) return [trapped, line];
    if (/^\|-enditem\|.*\|\[from\] move: Knock Off$/.test(line)) return [`${line}|[of] ${user}`];
    if (/^\|-ability\|.*\|\[from\] move: Entrainment$/.test(line)) return [`${line}|[of] ${user}`];
    // Since 5e8ead64b a condition that stops an attempted move names it too.
    const stopped = /^\|-activate\|([^|]+)\|move: ([^|]+)$/.exec(line);
    if (/^\|-enditem\|.*\|\[from\] gem$/.test(line) ||
        stopped && stopped[1] === user && lines[i - 1]?.replace('|[zeffect]|[still]', '|[still]') === `|move|${user}|${move}||[still]` &&
          Dex.moves.get(stopped[2]).condition?.onTryMove) {
      return [`${line}|[move] ${move}`];
    }
    if (move === 'Axe Kick' && /^\|-damage\|.*\|\[from\] highjumpkick$/.test(line)) return [line.replace('highjumpkick', 'axekick')];
    return ALLIES.test(line) && lines[i + 1] !== SWAP_HINT ? [line, SWAP_HINT] : [line];
  });
}

// An ability that replaces another is one line, with both and before anything the new
// one does. It used to be told after that, and a move told the end of the old one first.
const LOST = /^\|-endability\|([^|]*)\|([^|]+)\|\[from\] ?move: ([^|]*)$/;
const GAINED = /^\|-ability\|[^|]*\|([^|]*)\|\[from\] ?move: [^|]*(\|\[of\].*)?$/;
const COPIED = /^\|-ability\|([^|]*)\|([^|]*)\|(?:[^|[]*\|)?\[from\] ?ability: (?:Trace|Receiver|Power of Alchemy)\|/;
// A blocked copy prints the ally that fainted as the source, though
// the ability belongs to the survivor. Before 3a67660d9 that field was empty.
export function blockedCopy(lines, i) {
  const [, source, ability] = /^\|-ability\|([^|]*)\|([^|]+)$/.exec(lines[i]) || [];
  if (!ability || !lines[i - 1]?.startsWith('|faint|') || !Dex.abilities.get(ability).onAllyFaint) return;
  const fainted = lines[i - 1].split('|')[2];
  const [, holder, item] = /^\|-block\|([^|]+)\|item: (.+)$/.exec(lines[i + 1]) || [];
  if ((!source || source === fainted) && holder && holder !== fainted && holder.slice(0, 2) === fainted.slice(0, 2) && Dex.items.get(item).onSetAbility) {
    return { fainted, holder, ability };
  }
}

function replaced(lines) {
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    if (out[i].startsWith('|-ability||')) {
      const copy = blockedCopy(out, i);
      if (copy) out[i] = `|-ability|${copy.fainted}|${copy.ability}`;
    }
    const [, holder, old, move] = LOST.exec(out[i]) || [];
    if (move) {
      const end = from(out, i + 1, line => !NEXT_ACTION.test(line));
      const at = out.findIndex((line, k) => k > i && k < end && line.startsWith(`|-ability|${holder}|`) && GAINED.test(line));
      if (at < 0) continue;
      const [, ability, source = ''] = GAINED.exec(out[at]);
      const user = move === 'Entrainment' && !source && out.slice(0, i).findLast(line => line.startsWith('|move|'))?.split('|')[2];
      out.splice(at, 1);
      out[i] = `|-ability|${holder}|${ability}|${old}|[from] move: ${move}${user ? `|[of] ${user}` : source}`;
      continue;
    }
    const [, copier, ability] = COPIED.exec(out[i]) || [];
    if (!copier) continue;
    // Before 3a67660d9 a pending copy on re-entry could announce
    // the same ability both when copied and when starting.
    if (out[i - 1] === `|-ability|${copier}|${ability}` && out[i + 1] === out[i - 1] &&
        playedBefore(lines, Date.UTC(2025, 7, 13, 18, 11, 49))) out.splice(i + 1, 1);
    let first = i;
    for (let k = i - 1; k >= 0 && !NEXT_ACTION.test(out[k]); k--) {
      const at = out[k].split('|')[2] === copier, by = `|[from] ability: ${ability}`;
      if (at && (out[k] === `|-ability|${copier}|${ability}` || out[k] === `|-ability|${copier}|${ability}|boost` || out[k].endsWith(by) || out[k].split('|')[3] === `ability: ${ability}`) ||
        out[k].includes(`${by}|[of] ${copier}`)) first = k;
    }
    // Before 7bb2fd186 Trace waited for Update after suppression
    // ended. Today it runs at Start. Neither participant may be the
    // entrant whose arrival first made this copy possible.
    if (out[i].includes('|[from] ability: Trace|') && playedBefore(lines, SWITCHES_TOGETHER)) {
      // The copier's own item used to start before the copy.
      // Keep any announcements of the copied ability with it.
      const [, holder, item] = /^\|-item\|([^|]+)\|([^|]+)$/.exec(out[first - 1]) || [];
      if (holder === copier && Dex.items.get(item).onStart && lines.includes('|gen|9') && lines.includes('|gametype|singles')) {
        out.splice(i, 0, ...out.splice(first - 1, 1));
        first--;
        i--;
      }
      const by = out[i].split('|[of] ')[1];
      let at = first;
      while (at && out[at - 1].startsWith('|faint|')) at--;
      const entered = /^\|(?:switch|drag)\|([^|]*)\|/.exec(out[at - 1])?.[1];
      if (entered && entered !== copier && entered !== by) at--;
      // Another holder can have restarted its weather before the
      // switch. Keep that announcement ahead of the copy.
      const prior = /^\|-weather\|[^|]*\|\[from\] ability: /.test(out[at - 1]) ? at - 2 : at - 1;
      if (by && /^\|-end\|[^|]*\|ability: Neutralizing Gas$/.test(out[prior])) first = at;
    }
    if (first < i) out.splice(first, 0, ...out.splice(i, 1));
    // Before 5ead2874e an earlier entrance could leave a copy pending.
    // On returning, the ability then spoke before the entry conditions.
    // Logs still show the old order on 11 October, after the upstream fix.
    const entered = line => line?.startsWith(`|switch|${copier}|`) || line?.startsWith(`|drag|${copier}|`);
    if (!entered(out[first - 1]) || !playedBefore(lines, Date.UTC(2025, 9, 12)) || !out.slice(0, first - 1).some(entered)) continue;
    if (out[i + 1] === `|-ability|${copier}|${ability}|boost` && out[i + 2]?.startsWith(`|-boost|${copier}|`)) i += 2;
    // A stat drop can precede another entry condition.
    let end = i + 1;
    while (out[end]?.split('|')[2] === copier) {
      const line = out[end], source = line.split('|')[3];
      if (HAS_HP.test(line)) {
        const cause = line.split('|[from] ')[1]?.replace(/^move: /, '');
        if (!cause || !Dex.conditions.get(cause).onSwitchIn) break;
        end++;
      } else if (line.startsWith('|-activate|') && source?.startsWith('move: ') &&
          Dex.conditions.get(source.slice(6)).onSwitchIn && out[end + 1]?.startsWith(`|-unboost|${copier}|`)) end += 2;
      else break;
    }
    // A pending copy could announce its start twice. The original
    // holder may have announced its own entry between the two.
    if (end > i + 1 && i === first + 1 && out[i] === `|-ability|${copier}|${ability}` && out[end] === out[i]) out.splice(end, 1);
    const start = `|-start|${copier}|ability: ${ability}`;
    if (first === i && out[end] === start && out[end + 1] === start) out.splice(end + 1, 1);
    if (i === first + 2 && out[first + 1] === `|-activate|${copier}|ability: ${ability}` &&
        out[i].startsWith(`|-start|${copier}|`) && out[i].endsWith('|[silent]')) {
      const by = out[first].split('|[of] ')[1];
      const repeat = from(out, end, line => line.startsWith('|-') && line.split('|')[2] === by);
      if (out[repeat] === out[first + 1] && out[repeat + 1] === out[i]) out.splice(repeat, 2);
    }
    if (end > i + 1) out.splice(first, 0, ...out.splice(i + 1, end - i - 1));
    i = end - 1;
  }
  return out;
}

// What Steel Beam and Mind Blown cost their user comes after the knock-outs they made,
// and the HP-triggered Berries their targets ate. Until the summer of 2026 it came first, with the
// user's own knock-out or Berry.
const COST = /^\|-damage\|([^|]*)\|[^|]*\|\[from\] ?(?:steelbeam|mindblown)$/i;
function paidLast(lines) {
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    // Between 954c7e8fd and 1058f2d31 the cost was already paid
    // in the new order, but the log called it ordinary recoil.
    if (out[i].endsWith('|[from] Recoil') && playedBefore(lines, Date.UTC(2026, 6, 15, 17, 30, 29)) &&
        !playedBefore(lines, Date.UTC(2026, 6, 15, 16, 27, 45))) {
      let at = i - 1;
      while (at >= 0 && !OVER.test(out[at])) at--;
      const [, kind, who, name] = out[at]?.split('|') || [];
      if (kind === 'move' && out[i].startsWith(`|-damage|${who}|`) && Dex.moves.get(name).mindBlownRecoil) {
        out[i] = out[i].replace(/Recoil$/, Dex.conditions.get(name).id);
      }
      continue;
    }
    const user = COST.exec(out[i])?.[1];
    if (!user) continue;
    const of = line => line.split('|')[2];
    // Against a Substitute the cost now falls inside the hit,
    // before items responding to damage to the Substitute.
    const [, event, holder, item] = out[i - 1]?.split('|') || [];
    if (event === '-enditem' && Dex.items.get(item).onAfterSubDamage &&
        (out[i - 2] === `|-end|${holder}|Substitute` || out[i - 2] === `|-activate|${holder}|move: Substitute|[damage]`)) {
      [out[i - 1], out[i]] = [out[i], out[i - 1]];
      continue;
    }
    // An ally handing over an item goes with the berry it replaces.
    const own = from(out, i + 1, line => line === `|faint|${user}` || HANDED_ON.exec(line)?.[1] === user ||
      of(line) === user && /^\|-(?:end\|.*\|\[silent\]|enditem\|.*\|\[eat\]|\w+\|.*\|\[from\] item: .*)$/.test(line));
    // After 954c7e8fd the cost is still printed before the target's
    // AfterMoveSecondary boost, but a faint it causes waits until after.
    // Leave boosts triggered by the faint itself where they were.
    const boost = /^\|-ability\|([^|]+)\|([^|]+)\|boost$/.exec(out[own]);
    if (boost && out[i + 1] === `|faint|${user}` && out[i - 1]?.startsWith(`|-damage|${boost[1]}|`) &&
        Dex.abilities.get(boost[2]).onAfterMoveSecondary && playedBefore(lines, Date.UTC(2026, 6, 15, 16, 27, 45))) {
      const after = from(out, own + 1, line => of(line) === boost[1] && /^\|-(?:un)?boost\|/.test(line));
      if (after > own + 1) out.splice(i + 1, after - i - 1, ...out.slice(own, after), ...out.slice(i + 1, own));
      i = after - 1;
      continue;
    }
    // HP triggers precede payment. Items reacting to the completed
    // move now go between payment and the user's faint.
    const after = line => line?.startsWith('|-enditem|') && of(line) !== user && Dex.items.get(line.split('|')[3]).onAfterMoveSecondary;
    const eaten = (who, at) => out[at - 1] === `|-enditem|${who}|${out[at].split('|[from] item: ')[1]}|[eat]`;
    // An HP-triggered item can heal on use without an eating tag.
    const used = (line, at) => line.startsWith('|-enditem|') && out[at + 1]?.startsWith(`|-heal|${of(line)}|`) &&
      out[at + 1].endsWith('|[from] item: ' + line.split('|')[3]) && Dex.items.get(line.split('|')[3]).onUpdate;
    let end = from(out, own, (line, at) => of(line) !== user && !after(line) && (
      at > own && HANDED_ON.exec(line)?.[1] === of(out[at - 1]) ||
      /^\|-enditem\|.*\|\[eat\]/.test(line) || used(line, at) ||
      // One that was not used up heals at the end of the turn (Black Sludge).
      /^\|-heal\|.*\|\[from\] item: /.test(line) && out[at - 1].startsWith(`|-enditem|${of(line)}|${line.split('|[from] item: ')[1]}`) ||
      line === `|-start|${of(line)}|confusion` && at >= own + 2 &&
        out[at - 1].startsWith(`|-heal|${of(line)}|`) && eaten(of(line), at - 1) ||
      /^\|-(?:un)?boost\|/.test(line) && eaten(of(line), at)
    ));
    let fell = from(out, end, (line, at) => of(line) !== user && (
      /^\|(?:faint\||(?:-end|detailschange)\|.*\|\[silent\])/.test(line) ||
      /^\|-end\|[^|]*\|ability: /.test(line) && out[at - 1] === `|faint|${of(line)}`
    ));
    // When an ability ends on a knockout, other abilities can
    // restart before the user pays the cost of the move.
    if (fell > end && /^\|-end\|[^|]*\|ability: /.test(out[fell - 1])) {
      fell = from(out, fell, line => /^\|-ability\|[^|]+\|[^|]+$/.test(line) ||
        /^\|-(?:start|weather|fieldstart)\|.*\|(?:\[from\] )?ability: /.test(line));
    }
    if (fell > end) end = from(out, fell, line => line.startsWith(`|-ability|${user}|`) && line.endsWith('|boost') || line.startsWith(`|-boost|${user}|`));
    const last = out[i + 1] === `|faint|${user}` && after(out[end]) ?
      from(out, end, line => after(line) || line.startsWith('|-boost|') && line.includes('|[from] item: ')) : end;
    if (last > own) out.splice(i, last - i, ...out.slice(own, end), out[i], ...out.slice(end, last), ...out.slice(i + 1, own));
    i = Math.max(i, last - 1);
  }
  return out;
}

// What a change of stats sets off comes once the move, entrance or turn end that
// caused it is over: a Mirror Herb and Opportunist since 29 January 2025, the two others since 16 May
// 2025. Before that they were used at once, in the middle of it. After an entrance they
// go in this order.
const EFFECT_ORDER = Date.UTC(2025, 0, 30);
const WAITING = [
  { item: 'White Herb', since: Date.UTC(2025, 4, 17), then: (line, holder) => line === `|-clearnegativeboost|${holder}|[silent]` },
  // A copied boost can be reversed. A capped stat in the same
  // group prints zero without the source.
  { item: 'Mirror Herb', since: EFFECT_ORDER, then: (line, holder) =>
    (line.startsWith(`|-boost|${holder}|`) || line.startsWith(`|-unboost|${holder}|`)) &&
    (line.endsWith('|[from] item: Mirror Herb') || line.endsWith('|0')) },
  { item: 'Opportunist', since: EFFECT_ORDER, then: (line, holder) => line.startsWith(`|-boost|${holder}|`) && !line.includes('|[from]') },
  { item: 'Eject Pack', since: Date.UTC(2025, 4, 17), then: () => false },
];
// The Berry that one eats once a move is over comes last: for what its own Life Orb cost it, or
// where its Berserk had to wait for the whole of the move first.
function beforeEating(lines, at) {
  const began = lines.slice(0, at).findLastIndex(line => line.startsWith('|move|')), waits = new Set();
  let first = at;
  for (let i = began + 1; i < at; i++) {
    const [, kind, who, what] = lines[i].split('|');
    if (kind === '-damage' && lines[i].endsWith('|[from] item: Life Orb') || kind === '-ability' && /^(?:Berserk|Anger Shell)$/.test(what)) waits.add(who);
    if (first === at && kind === '-enditem' && waits.has(who) && lines[i].endsWith('|[eat]')) first = i;
    else if (first < at && !(waits.has(who) && /^-(?:enditem|heal|boost|curestatus|start)$/.test(kind))) first = at;
  }
  return first;
}
// A replacement reveals the same combatant in the middle of the hit.
// The item waiting for that move to finish waits through the reveal.
const OVER = /^\|(?:$|(?:move|switch|drag|cant|turn|upkeep|win|tie|-terastallize|-mega|-burst|-zpower)(?:\||$)|-activate\|[^|]*\|(?:confusion|ability: Dancer|move: (?:Attract|Struggle))(?:\||$)|-prepare\|.*\|\[premajor\]$)/;
// A cure or a silent end on the way out belongs to the next
// switch, even when two Pokemon leave one after the other.
function beforeLeaving(lines, at, next, start = 0) {
  const slot = /^\|(?:switch|drag)\|(p[1-4][a-d]: )/.exec(next)?.[1];
  while (slot && at > start) {
    const line = lines[at - 1];
    if (!(line.startsWith(`|-end|${slot}`) && line.endsWith('|[silent]') ||
          line.startsWith(`|-curestatus|${slot}`) && line.includes('|[from] ability: Natural Cure'))) break;
    at--;
  }
  return at;
}
// Since 7bb2fd186 an item used on receipt can act before the transfer is
// announced. A swap can name either recipient first, a theft its donor first.
function onReceipt(out, lines, end, holder, item) {
  const receipt = line => line?.startsWith(`|-item|${holder}|${item}|[from] `) && !line.includes('|[from] ability: Frisk|');
  const transfer = line => /^\|-(?:item\|[^|]*\|[^|]*|enditem\|[^|]*\|[^|]*\|\[silent\])\|\[from\] /.test(line);
  if (receipt(lines[end]) || transfer(lines[end]) && receipt(lines[end + 1])) return out.length;
  let start = out.length;
  while (transfer(out[start - 1])) start--;
  let at = start;
  while (at < out.length && !receipt(out[at])) at++;
  if (at === out.length) return -1;
  const [, , , , source, donor] = out[at].split('|'), cause = source.slice(7);
  if (donor?.startsWith('[of] ')) {
    const loss = `|-enditem|${donor.slice(5)}|${item}|[silent]|[from] ${cause}`;
    return out[at - 1]?.startsWith(loss) ? at - 1 : at;
  }
  return out[start - 1]?.startsWith('|-activate|') && out[start - 1].includes(`|${cause}|[of] `) ? at : -1;
}
const usedOnBoost = line => /^\|-(?:enditem|ability(?=\|[^|]*\|Opportunist\|boost$))\|([^|]*)\|([^|]*)(?:\|boost)?$/.exec(line);
function waited(lines) {
  const waiting = WAITING.filter(({ since }) => playedBefore(lines, since));
  if (!waiting.length) return lines;
  const out = [], held = [];
  // Through Gen 4 a move is over before those it knocked out faint.
  const over = lines.some(line => /^\|gen\|[1-4]$/.test(line)) ? line => OVER.test(line) || line.startsWith('|faint|') : line => OVER.test(line);
  let entered = false;
  const used = () => {
    if (entered) held.sort((a, b) => a.after - b.after);
    // Of one and the same holder, the ability comes before the item.
    for (const [k, use] of held.entries()) {
      const item = use.item === 'Opportunist' ? held.slice(0, k).findIndex(other => other.holder === use.holder) : -1;
      if (item >= 0) held.splice(item, 0, ...held.splice(k, 1));
    }
    return held.splice(0).flatMap(({ told }) => told);
  };
  for (let i = 0; i < lines.length; i++) {
    const [, holder, item] = usedOnBoost(lines[i]) || [];
    // An entry cure can still precede a copy that already waited in
    // this version. Order them together by their current priorities.
    const use = (entered && held.length ? WAITING : waiting).find(use => use.item === item);
    // Since 7bb2fd186 simultaneous updates on one holder put the
    // ability's change of forme and its cost before the item's cure.
    if (item && lines[i + 1]?.startsWith(`|-end|${holder}|`) && lines[i + 2]?.startsWith(`|detailschange|${holder}|`) &&
        lines[i - 1] === lines[i + 1].replace('|-end|', '|-start|') && playedBefore(lines, EFFECT_ORDER) && Dex.items.get(item).onUpdate) {
      const form = lines[i + 2].split('|')[3].split(',')[0], cost = lines[i + 3];
      if (cost?.startsWith(`|-damage|${holder}|`) && cost.endsWith(`|[from] pokemon: ${form}`)) {
        out.push(lines[i + 2], cost, lines[i], lines[i + 1]);
        i += 3;
        continue;
      }
    }
    if (use) {
      // Before 7bb2fd186 and 3db46c58e the boost was outside useItem,
      // so an ally could hand over its item before the boost was printed.
      const handed = line => HANDED_ON.exec(line)?.[1] === holder;
      const end = from(lines, i + 1, line => use.then(line, holder) || handed(line));
      const told = lines.slice(i, end);
      if (handed(told[1])) told.push(...told.splice(1, 1));
      i = end - 1;
      // Before 7bb2fd186 each hit announced its own copy. Today the
      // same activation prints one total per stat, in first-seen order.
      const prior = item === 'Opportunist' && held.find(x => x.told[0] === told[0]);
      if (prior) {
        const boosts = [...prior.told.slice(1), ...told.slice(1)];
        if (boosts.every(line => /^\|-boost\|[^|]+\|\w+\|\d+$/.test(line))) {
          const totals = new Map();
          for (const line of boosts) {
            const key = line.slice(0, line.lastIndexOf('|'));
            totals.set(key, (totals.get(key) || 0) + Number(line.slice(key.length + 1)));
          }
          prior.told = [told[0], ...Array.from(totals, ([key, amount]) => `${key}|${amount}`)];
          continue;
        }
      }
      if (Dex.items.get(item).onStart) {
        const at = onReceipt(out, lines, end, holder, item);
        if (at >= 0) {
          out.splice(at, 0, ...told);
          continue;
        }
      }
      // Before 3db46c58e a drop on entry could wait until the
      // next turn's first update. The cure now closes the entry.
      if (entered && told[1] === `|-clearnegativeboost|${holder}|[silent]`) {
        // From 7bb2fd186 the entry cure already ran at the same
        // priority as the energy. Keep their observed order.
        if (energy.test(lines[end]) && !playedBefore(lines, EFFECT_ORDER)) {
          out.push(...told);
          continue;
        }
        const turn = out.findLastIndex(l => l !== '|' && !l.startsWith('|t:|'));
        if (out[turn]?.startsWith('|turn|')) {
          const entry = out.findLastIndex((l, k) => k < turn && NEXT_ACTION.test(l));
          if (ENTERED.test(out[entry]) && out.slice(entry, turn).some(l => l.startsWith(`|-unboost|${holder}|`))) {
            out.splice(turn, 0, ...told);
            continue;
          }
        }
      }
      // One picked up as the turn ended was used after the last of that, and is now a part of it.
      const ending = out.lastIndexOf('|upkeep');
      if (item === 'White Herb' && ending >= 0 && out.slice(ending + 1).every(line => line === '|')) out.splice(ending, 0, ...told);
      else held.push({ after: WAITING.indexOf(use), item, holder, told });
      continue;
    }
    // An item now used after entry is still there for Frisk. When
    // the other slot was identified, restore both in position order.
    if (entered && held.length && lines[i].startsWith('|-item|')) {
      const [, side, pos, source] = /^\|-item\|(p[12])([ab]): [^|]+\|[^|]+(\|\[from\] ability: Frisk\|\[of\] [^|]+)/.exec(lines[i]) || [];
      const partner = side && side + (pos === 'a' ? 'b: ' : 'a: ');
      const other = partner && !lines[i + (pos === 'a' ? 1 : -1)]?.includes(source) &&
        held.find(x => x.holder.startsWith(partner) && x.told[0].startsWith('|-enditem|'));
      if (other) {
        const shown = `|-item|${other.holder}|${other.item}${source}`;
        out.push(...(pos === 'a' ? [lines[i], shown] : [shown, lines[i]]));
        continue;
      }
    }
    if (held.length && lines[i].startsWith('|replace|')) {
      const shown = lines[i].split('|')[2];
      for (const use of held) {
        if (use.holder.slice(0, 3) !== shown.slice(0, 3)) continue;
        use.told = use.told.map(line => line.replace(`|${use.holder}|`, () => `|${shown}|`));
        use.holder = shown;
      }
    }
    // An entry item can precede the next evolution. The new
    // details and the evolution announcement are a single action.
    if (held.length && (over(lines[i]) || INTERCEPTED.test(lines[i]) || entered && lines[i].startsWith('|detailschange|') &&
        /^\|-(?:mega|burst)\|/.test(lines[i + 1]))) {
      const mover = /^\|(?:move|cant)\|([^|]*)/.exec(lines[i])?.[1];
      const at = mover ? beforeMoving(out, out.length, mover) : beforeLeaving(out, out.length, lines[i]);
      out.splice(entered ? at : beforeEating(out, at), 0, ...used());
    }
    if (/^\|(?:switch|drag|move)\|/.test(lines[i])) entered = !lines[i].startsWith('|move|');
    out.push(lines[i]);
  }
  return [...out, ...used()];
}

// Before 7bb2fd186 an item and an ability reacting together on
// one holder could run in either order. Ask today's comparator:
// an item with its own priority can still come first.
function simultaneousBoost(lines) {
  if (!playedBefore(lines, SLOT_ORDER)) return lines;
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    const [, who, name] = /^\|-enditem\|([^|]+)\|([^|]+)(?:\|\[eat\]|\|\[of\] .*)?$/.exec(out[i]) || [];
    if (!who) continue;
    const at = from(out, i + 1, l => l.startsWith(`|-boost|${who}|`) && l.endsWith('|[from] item: ' + name));
    const [, holder, boost] = /^\|-ability\|([^|]+)\|([^|]+)\|boost$/.exec(out[at]) || [];
    if (holder !== who) continue;
    const ability = Dex.abilities.get(boost), item = Dex.items.get(name);
    const event = ['onAfterMoveSecondary', 'onAfterBoost'].find(key => ability[key] && item[key]);
    if (!event) continue;
    const order = effect => Battle.prototype.resolvePriority({ effect }, event);
    if (Battle.prototype.comparePriority(order(ability), order(item)) >= 0) continue;
    const end = from(out, at + 1, l => /^\|-(?:un)?boost\|[^|]+\|\w+\|\d+$/.test(l) && l.split('|')[2] === who);
    if (end > at + 1) out.splice(i, 0, ...out.splice(at, end - at));
    i = end - 1;
  }
  return out;
}

// An Air Balloon shows itself before Quark Drive and Protosynthesis start, since 29
// January 2025.
function balloonFirst(lines) {
  if (!playedBefore(lines, EFFECT_ORDER)) return lines;
  const out = lines.slice();
  for (let i = 2; i < out.length; i++) {
    const holder = /^\|-item\|([^|]*)\|Air Balloon$/.exec(out[i])?.[1];
    if (!holder || !out[i - 1].startsWith(`|-start|${holder}|`)) continue;
    const [, who, name] = /^\|-activate\|([^|]+)\|ability: (Quark Drive|Protosynthesis)$/.exec(out[i - 2]) || [];
    if (who !== holder) continue;
    // An ability triggered by a new field runs with that change,
    // before the holder's own entry effects even today.
    const ability = Dex.abilities.get(name), field = out[i - 3];
    if (ability.onTerrainChange && field?.startsWith('|-fieldstart|') ||
        ability.onWeatherChange && field?.startsWith('|-weather|')) continue;
    out.splice(i - 2, 0, ...out.splice(i, 1));
  }
  return out;
}

// Through Gen 4 what a move takes with a hit (Thief, Knock Off, Rapid Spin) comes before what
// the resulting ability announces, since 11 April 2026. It came after that before.
const TAKES_FIRST = Date.UTC(2026, 3, 12), TAKES = /\|\[from\] move: (?:Thief|Covet|Knock Off|Rapid Spin)(?:\||$)/;
const TOUCHED = /^\|-(?:status|start|damage)\|([^|]*)\|.*\|\[from\] ability: (?:Static|Poison Point|Flame Body|Effect Spore|Cute Charm|Rough Skin)\|\[of\] /;
function takesFirst(lines) {
  if (!lines.some(line => /^\|gen\|[1-4]$/.test(line)) || !playedBefore(lines, TAKES_FIRST)) return lines;
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    const affected = TOUCHED.exec(out[i])?.[1] ||
      /^\|-start\|([^|]*)\|typechange\|[^|]*\|\[from\] ability: /.exec(out[i])?.[1];
    if (!affected) continue;
    const at = from(out, i + 1, line => line.startsWith('|-') && !TAKES.test(line)), end = from(out, at, line => TAKES.test(line));
    if (end === at || !out.slice(at, end).some(line => line.includes(`|[of] ${affected}`) || line.split('|')[2] === affected)) continue;
    out.splice(i, end - i, ...out.slice(at, end), ...out.slice(i, at));
    i = end - 1;
  }
  return out;
}

// Upstream wrote Gen 3 anew in October 2026. Whoever enters now meets the Spikes and
// starts its weather before the next one enters, and at the start of a battle the
// weather comes ahead of an Intimidate. Destiny Bond and Grudge are told before their
// user faints, and what Pursuit does to a switch after. One asleep or frozen no longer
// catches a Pokemon that leaves, so it is told that it cannot move once the switch is done.
const WEATHER = /^\|-weather\|[^|]*\|\[from\] ability: [^|]*\|\[of\] (.*)$/;
const LATE_SWITCH = '|-hint|Previously chosen switches continue in Gen 2-4 after a Pursuit target faints.';
// Since 18 October 2026 a Pokemon that a future move knocks out faints once the turn has
// ended, unless some effect still runs after it: a protection counts on for a turn, a
// charge, a recharge or a Perish Song as well.
const FAINT_FIRST = Date.UTC(2026, 9, 19);
const RUNS_ON = /^\|-(?:singleturn\|[^|]*\|(?:move: )?(?:Protect|Endure)|prepare\||start\|[^|]*\|perish)|^\|move\|[^|]*\|(?:Hyper Beam|Blast Burn|Frenzy Plant|Hydro Cannon|Lock-On|Mind Reader|Outrage|Petal Dance|Thrash)\|/;
export function delayedTarget(line, dex = Dex.forGen(3)) {
  const end = /^\|-end\|([^|]*)\|move: ([^|]+)$/.exec(line);
  return end && dex.moves.get(end[2]).flags?.futuremove && end[1];
}

const SLOT_ORDER = Date.UTC(2025, 0, 28, 22, 51, 17);
const recipient = line => /^\|-heal\|(p[12][ab]: [^|]+)\|[^|]*\|[^|]*\|\[wisher\] /.exec(line)?.[1];

function gen3(lines) {
  if (!lines.includes('|gen|3')) return lines;
  // Some servers name the setter on entry damage. Read the same
  // wording before grouping the announcements with each switch.
  const out = lines.map(inTodaysWords), sooner = playedBefore(lines, FAINT_FIRST);
  // Until 7bb2fd186 a slot's delayed heal belonged to the side and two
  // were shuffled. Today the recipients give the order. The same two
  // taking status damage or item heals show a compatible order,
  // even where a tie could have put either heal first.
  if (playedBefore(lines, SLOT_ORDER)) {
    const residual = /^\|-(?:damage|heal)\|(p[12]a: [^|]+)\|[^|]*\|\[from\] (?:brn|psn|item: Leftovers)$/;
    for (const [i, line] of out.entries()) {
      const first = recipient(line), second = first && recipient(out[i + 1]);
      if (!second || first.slice(0, 2) === second.slice(0, 2)) continue;
      const order = new Set();
      for (let j = i + 2; j < out.length && !NEXT_ACTION.test(out[j]); j++) {
        const who = residual.exec(out[j])?.[1];
        if (who) order.add(who);
      }
      if (order.has(first) && order.values().next().value === second) [out[i], out[i + 1]] = [out[i + 1], line];
    }
  }
  // An entry ability used to leave a stat lowered until after the
  // residuals, or even the first hit after an end-of-turn replacement.
  if (sooner) for (const [i, line] of out.entries()) {
    const holder = /^\|-enditem\|([^|]*)\|White Herb$/.exec(line)?.[1];
    if (!holder || out[i + 1] !== `|-clearnegativeboost|${holder}|[silent]`) continue;
    let drop = out.findLastIndex((l, k) => k < i && (l.startsWith('|-unboost|') || l !== '|' && NEXT_ACTION.test(l)));
    // A hit with no further drop can have triggered the overdue update.
    if (out[drop]?.startsWith('|move|') && out[drop].split('|')[4] === holder &&
        out[i - 1].startsWith(`|-damage|${holder}|`) && out.slice(drop + 1, i - 1).every(l => /^\|-(?:supereffective|resisted|crit)\|/.test(l))) {
      const turn = out.findLastIndex((l, k) => k < drop && l !== '|' && NEXT_ACTION.test(l));
      if (out[turn]?.startsWith('|turn|')) drop = turn - 1;
    }
    if (drop >= 2 && drop + 1 < i && out[drop].startsWith(`|-unboost|${holder}|`) &&
        /^\|-ability\|[^|]*\|[^|]*\|boost$/.test(out[drop - 1]) && out[drop - 2]?.startsWith('|switch|')) {
      out.splice(drop + 1, 0, ...out.splice(i, 2));
    }
  }
  let turn = 0, began = 0;
  const ownOf = pokemon => line => WEATHER.exec(line)?.[1] === pokemon || turn && line.startsWith(`|-damage|${pokemon}|`) && line.endsWith('|[from] Spikes');
  for (let i = 0; i < out.length; i++) {
    if (out[i].startsWith('|turn|')) { turn++; began = i; }
    if (delayedTarget(out[i])) {
      const hit = from(out, i + 1, line => /^\|-(?:supereffective|resisted|crit)\|/.test(line)), fell = /^\|-damage\|([^|]*)\|0 fnt$/.exec(out[hit])?.[1];
      if (sooner && fell && out[hit + 1] === `|faint|${fell}` && out[hit + 2] === '|upkeep' && !out.slice(began, i).some(line => RUNS_ON.test(line))) {
        out.splice(hit + 1, 2, out[hit + 2], out[hit + 1]);
      }
    }
    const leaving = /^\|-activate\|([^|]*)\|move: Pursuit$/.exec(out[i])?.[1];
    if (leaving && /^\|cant\|[^|]*\|(?:slp|frz)$/.test(out[i + 1]) && out[i + 2]?.startsWith(`|switch|${leaving.slice(0, 3)}`)) {
      const end = from(out, i + 3, line => !NEXT_ACTION.test(line));
      out.splice(i, end - i, ...out.slice(i + 2, end), out[i + 1]);
    }
    // The hint follows the entire faint sequence, including an
    // activation that can take the attacker down as well.
    const late = out[i] === LATE_SWITCH;
    const at = late ? i + 1 : i;
    const fell = /^\|faint\|(.*)$/.exec(out[at])?.[1];
    if (fell) {
      const active = out[at + 1] === `|-activate|${fell}|move: Destiny Bond` ||
        /^\|-activate\|[^|]*\|move: Grudge\|/.test(out[at + 1]);
      // Neither faint callback announces anything today if the
      // attacker has already fainted from its own move.
      const first = active && out[at - 1]?.startsWith('|faint|') && out[at - 1].slice(7);
      if (first && out.slice(0, at).findLast(line => line.startsWith('|move|'))?.startsWith(`|move|${first}|`)) {
        out.splice(at + 1, 1);
      } else if (active) out.splice(at, 2, out[at + 1], out[at]);
      if (late) {
        out.splice(i, 1);
        out.splice(from(out, active ? i + 1 : i, line => line.startsWith('|faint|')), 0, LATE_SWITCH);
      }
    }
    if (!/^\|(?:switch|drag)\|/.test(out[i])) continue;
    const last = from(out, i, line => /^\|(?:switch|drag)\|/.test(line)), end = from(out, last, line => !NEXT_ACTION.test(line));
    const entered = [];
    for (let k = i; k < last; k++) {
      const pokemon = out[k].split('|')[2];
      // Spikes now precede the entrant's cure. Its status was still
      // present when the simulator printed the damage.
      const status = out[k].split('|')[4]?.split(' ')[1];
      if (status) {
        const cure = out.indexOf(`|-curestatus|${pokemon}|${status}|[msg]`, last);
        if (cure >= last && cure < end) for (let j = cure + 1; j < end; j++) {
          if (ownOf(pokemon)(out[j]) && out[j].startsWith('|-damage|')) out[j] = out[j].replace(/(\|\d+\/\d+)\|/, `$1 ${status}|`);
        }
      }
      const own = out.slice(last, end).filter(ownOf(pokemon));
      entered.push([out[k], own.sort((a, b) => WEATHER.test(a) - WEATHER.test(b))]);
    }
    const moved = new Set(entered.flatMap(([, own]) => own)), rest = out.slice(last, end).filter(line => !moved.has(line));
    // On simultaneous entrances the copy used to print as soon as
    // its holder entered. It now waits for the copied ability's drop.
    if (entered.length === 2 && rest[0]?.includes('|[from] ability: ')) {
      const [, , who, ability, source, from, of] = rest[0].split('|');
      if (from === '[from] ability: ' + source && of?.startsWith('[of] ') &&
        rest[1] === `|-ability|${of.slice(5)}|${ability}|boost` && rest[2]?.startsWith(`|-unboost|${who}|`)) {
        rest.splice(0, 3, rest[1], rest[2], rest[0]);
      }
    }
    // Where two bring the same weather, the first one to enter has started it before the other.
    for (const [k, [, own]] of turn ? entered.entries() : []) {
      const at = own.findIndex(line => WEATHER.test(line)), ability = /\[from\] ability: ([^|]*)/.exec(own[at])?.[1];
      const first = ability && entered.slice(0, k).find(([line, own]) => !own.some(line => line.includes('|0 fnt|')) &&
        Object.values(Dex.forGen(3).species.get(line.split('|')[3].split(',')[0]).abilities).every(name => name === ability));
      if (first) first[1].push(own.splice(at, 1)[0].replace(/\|\[of\] .*$/, () => `|[of] ${first[0].split('|')[2]}`));
    }
    // Until then a White Herb undid what a Baton Pass brought before the ability of the one that got it.
    const herb = sooner ? rest.findIndex((line, k) => /^\|-enditem\|[^|]*\|White Herb$/.test(line) && rest[k + 1]?.startsWith('|-clearnegativeboost|') && entered.some(([way]) => way.split('|')[2] === line.split('|')[2])) : -1;
    if (herb >= 0) {
      const done = from(rest, herb + 2, line => line.startsWith(`|-ability|${rest[herb].split('|')[2]}|`) || /^\|-(?:unboost|fail)\|/.test(line));
      rest.splice(herb, done - herb, ...rest.slice(herb + 2, done), rest[herb], rest[herb + 1]);
    }
    // One in love with whoever left gets over it once the one that enters is done.
    const over = rest.findIndex(line => /^\|-end\|[^|]*\|Attract\|\[silent\]$/.test(line));
    if (over >= 0) {
      const done = from(rest, over + 1, line => entered.some(([way]) => line.startsWith(`|-ability|${way.split('|')[2]}|`)) || /^\|-(?:unboost|fail)\|/.test(line));
      rest.splice(over, done - over, ...rest.slice(over + 1, done), rest[over]);
    }
    // One that the Spikes knock out faints before the next one enters, and so does whoever takes its place come in
    // before that. Where nobody does, the battle is over and the others never entered.
    const down = turn ? entered.findIndex(([line, own], k) => k < entered.length - 1 && own.includes(`|-damage|${line.split('|')[2]}|0 fnt|[from] Spikes`)) : -1;
    const loser = down >= 0 && entered[down][0].split('|')[2];
    if (loser && out[end] === `|faint|${loser}`) {
      // A replacement can fall to the same entry hazard. Finish
      // that side's requests before admitting the waiting opponent.
      let next = end, relief;
      do {
        next = from(out, next + 1, line => !/^\|(?:switch|move|turn|win|tie)\|/.test(line));
        relief = out[next]?.startsWith(`|switch|${loser.slice(0, 3)}`) ? from(out, next + 1, line => !NEXT_ACTION.test(line)) : next;
        if (relief === next || out[relief] !== `|faint|${out[next].split('|')[2]}`) break;
        next = relief;
      } while (next < out.length);
      const before = entered.slice(0, down + 1).flat(2);
      if (relief > next || /^\|(?:win|tie)\|/.test(out[next] || '')) {
        const others = relief > next ? [...entered.slice(down + 1).flat(2), ...rest] : [];
        // What the abilities of all of them do comes once they are in.
        const arrived = out[next]?.split('|')[2], late = out.slice(next + 1, relief).filter(line => !ownOf(arrived)(line));
        out.splice(i, relief - i, ...before, ...out.slice(end, relief).filter(line => !late.includes(line)), ...others, ...late);
        i = i + before.length + relief - end + others.length - 1;
        continue;
      }
    }
    const block = turn ? entered.flat(2) : [...entered.map(([line]) => line), ...entered.flatMap(([, own]) => own)];
    out.splice(i, end - i, ...block, ...rest);
    i = end - 1;
  }
  return out;
}

// Before 7aa073fb2 a spread move could also print a miss on the
// commanding partner. Showdown decides whether the move is spread
// before checking protection and immunity. The tag lists only the
// hits, so count the other printed recipients too.
function withoutCommandingMiss(lines, i, partners) {
  const move = lines[i - 1];
  const [, , who, what, extra] = lines[i].split('|');
  if (extra !== undefined || !move?.startsWith(`|move|${who}|`)) return;
  const [single, tag] = move.split('|[spread] ');
  const commanding = new Set(partners.values());
  if (tag === undefined || !commanding.has(what)) return;
  const slots = new Set(tag.split(',').filter(slot => /^p[12][ab]$/.test(slot)));
  for (let j = i + 1; j < lines.length; j++) {
    const [, event, target, effect, detail] = lines[j].split('|');
    let recipient;
    if (event === '-miss' && target === who) recipient = effect;
    else if (event === '-immune' || (event === '-activate' && /^(?:move|ability): /.test(effect)) ||
        (event === '-ability' && detail === 'boost' && lines[j + 1]?.startsWith(`|-boost|${target}|`))) recipient = target;
    if (!/^p[12][ab]: /.test(recipient)) break;
    slots.add(recipient.slice(0, 3));
  }
  slots.delete(who.slice(0, 3));
  for (const by of commanding) if (by) slots.delete(by.slice(0, 3));
  if (slots.size >= 2) return move;

  // With just one recipient, a hit could have done different damage.
  // An empty tag and an explicit block or miss prove no hit landed.
  const target = single.split('|')[4];
  if (tag || slots.size !== 1 || !slots.has(target?.slice(0, 3))) return;
  if (lines[i + 1] === `|-miss|${who}|${target}`) return single + '|[miss]';
  if (lines[i + 1]?.startsWith(`|-activate|${target}|move: `)) return single;
}

// Before 239efba02, Champions still reported the attempt to raise a
// stat after the commanding partner fainted. Only a printed zero can
// disappear without changing what happened in the battle.
function commanded(lines) {
  if (!lines.some(line => line.includes('|ability: Commander|')) ||
      !lines.some(line => line.startsWith('|tier|[Gen 9 Champions]')) ||
      !playedBefore(lines, Date.UTC(2026, 11, 5, 6, 45, 41))) return lines;
  const printedZero = playedBefore(lines, Date.UTC(2026, 11, 3, 5, 0, 41));
  const partners = new Map();
  const out = [];
  let user;
  for (const [i, line] of lines.entries()) {
    const [, kind, who, what, of] = line.split('|');
    if (kind === '-activate' && what === 'ability: Commander' && of?.startsWith('[of] ')) partners.set(of.slice(5), who);
    if (kind === 'faint') for (const [ally, by] of partners) if (by === who) partners.set(ally, null);
    if (kind === 'switch' || kind === 'drag' || kind === 'faint') partners.delete(who);
    if (kind === '-miss') {
      const replacement = withoutCommandingMiss(lines, i, partners);
      if (replacement) {
        out[out.length - 1] = replacement;
        continue;
      }
    }
    if (NEXT_ACTION.test(line) && kind !== 'faint') {
      user = printedZero && kind === 'move' && what === 'Order Up' && partners.get(who) === null ? who : null;
    }
    if (user && who === user && kind === '-boost' && /\|(?:atk|def|spe)\|0$/.test(line)) continue;
    out.push(line);
  }
  return out;
}

// The team preview of the Champions formats shows who is shiny, since 18 April 2026.
const SHOWN_SHINY = Date.UTC(2026, 3, 19);
function shone(lines) {
  if (!lines.some(line => line.startsWith('|tier|[Gen 9 Champions]')) || !playedBefore(lines, SHOWN_SHINY)) return lines;
  const shiny = new Set(lines.flatMap(line => /^\|(?:switch|drag)\|(p[1-4])[a-d]: [^|]*\|([^|]*), shiny\|/.exec(line)?.slice(1).join('|') || []));
  return lines.map((line) => {
    const [, kind, side, details, ...rest] = line.split('|');
    return kind === 'poke' && shiny.has(`${side}|${details}`) ? ['', kind, side, `${details}, shiny`, ...rest].join('|') : line;
  });
}

// Whoever comes in for one that left by its own move says so, which it did not before
// late 2022.
const LEAVING = /^\|move\|(p[1-4][a-d]): [^|]*\|(Baton Pass|U-turn|Volt Switch|Flip Turn|Parting Shot|Teleport|Chilly Reception|Shed Tail)(?:\||$)/;
function relieved(lines) {
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    const [, slot, move] = LEAVING.exec(out[i]) || [];
    if (!slot) continue;
    const at = from(out, i + 1, line => !/^\|(?:move|switch|drag|replace|cant|turn|upkeep|win|tie)(?:\||$)/.test(line) && !line.startsWith(`|faint|${slot}`));
    if (out[at]?.startsWith(`|switch|${slot}`) && !out[at].includes('|[from]')) out[at] += `|[from] ${move}`;
  }
  return out;
}

// A Tera Blast of a Terastallized Pokemon says its type with the move since 18 September
// 2023, and an Ivy Cudgel under a mask since 14 November 2023 (3a8818fe7).
// Smogtours still omitted the latter on 18 November.
const COLOURED = [['Tera Blast', Date.UTC(2023, 8, 19)], ['Ivy Cudgel', Date.UTC(2023, 10, 19)]];
const MASKS = { Hearthflame: 'Fire', Wellspring: 'Water', Cornerstone: 'Rock' };
function coloured(lines) {
  if (!COLOURED.some(([, date]) => playedBefore(lines, date))) return lines;
  const types = new Map(), id = who => who.replace(/^(p[1-4])[a-d]/, '$1');
  return lines.map((line) => {
    const [, kind, who, name] = line.split('|');
    if (kind === '-terastallize') types.set(`${id(who)} Tera Blast`, name);
    if (['switch', 'drag', 'replace'].includes(kind)) types.set(`${id(who)} Ivy Cudgel`, MASKS[/^Ogerpon-(\w+)/.exec(name)?.[1]]);
    const type = kind === 'move' && COLOURED.some(([move, date]) => move === name && playedBefore(lines, date)) && types.get(`${id(who)} ${name}`);
    return type && !/\|\[(?:anim|notarget|still)\]/.test(line) ? line.replace(/(?=\|\[miss\]|$)/, `|[anim] ${name} ${type}`) : line;
  });
}

// A Fickle Beam at double power says so with its move as well, since 30 December 2023.
function allOut(lines) {
  const out = lines.slice();
  for (const [i, line] of lines.entries()) {
    const user = /^\|-activate\|([^|]*)\|move: Fickle Beam$/.exec(line)?.[1], at = user && out.findLastIndex((x, k) => k < i && x.startsWith('|move|'));
    if (out[at]?.startsWith(`|move|${user}|Fickle Beam|`) && !out[at].includes('|[anim]')) out[at] += '|[anim] Fickle Beam All Out';
  }
  return out;
}

// From 9 to 14 March 2025, when an item or residual drain could not heal,
// Showdown called it a refused move by the source and erased the last move's
// target. Restore only a successful move at the sole foe still on the field.
function blockedDrain(lines) {
  if (!lines.includes('|gametype|singles') || !playedBefore(lines, Date.UTC(2025, 3, 1))) return lines;
  const out = [];
  let at;
  for (const line of lines) {
    if (line.startsWith('|move|')) at = out.length;
    const [, foe, effect] = /^\|cant\|([^|]+)\|move: Heal Block\|([^|]+)$/.exec(line) || [];
    if (foe && at != null) {
      const [, , user, name] = out[at].split('|');
      const move = Dex.moves.get(name), result = out[at + 1], cost = out.at(-1);
      if (move.target === 'normal' && out[at] === `|move|${user}|${name}||[still]`) {
        const hit = /^\|-damage\|([^|]+)\|[^|]+$/.exec(result)?.[1];
        const drain = (from, to) => cost.startsWith(`|-damage|${from}|`) && cost.endsWith(`|[from] ${effect}|[of] ${to}`);
        if (user[1] !== foe[1] && drain(foe, user) &&
            (move.status && result === `|-status|${foe}|${move.status}` ||
             move.volatileStatus && result === `|-start|${foe}|move: ${name}` ||
             move.flags?.futuremove && result === `|-start|${user}|move: ${name}`)) {
          out[at] = `|move|${user}|${name}|${foe}`;
          continue;
        }
        // The successful hit itself can have blocked the drain.
        if (hit && hit[1] !== user[1] && foe === user && drain(user, hit) && out[at + 2] === `|-start|${hit}|move: Heal Block`) {
          out[at] = `|move|${user}|${name}|${hit}`;
          continue;
        }
        // The refusal names the victim even when the attacker's
        // item tried to heal it. Keep the disclosed item.
        if (hit === foe && user[1] !== foe[1] && cost === result && /\bthis\.heal\(/.test(Dex.items.get(effect).onAfterMoveSecondarySelf) &&
            !playedBefore(lines, Date.UTC(2025, 2, 9)) && playedBefore(lines, Date.UTC(2025, 2, 15))) {
          out[at] = `|move|${user}|${name}|${foe}`;
          out.push(`|-activate|${user}|item: ${effect}|[blocked]`);
          continue;
        }
      }
    }
    if (!line.startsWith('|move|') && line !== '|' && NEXT_ACTION.test(line)) at = null;
    out.push(line);
  }
  return out;
}

// A Psychic Noise that found Heal Block there already said that it failed to block again, until 22 April 2024.
function blocked(lines) {
  let move = '';
  return lines.filter(line => {
    if (line.startsWith('|move|')) move = line.split('|')[3];
    return !(move === 'Psychic Noise' && /^\|-fail\|[^|]*\|move: Heal Block$/.test(line));
  });
}

// From 9 to 14 March 2025 a blocked heal also printed a refusal
// for the user and blanked its target. The failure names the recipient.
function refusedHeal(lines) {
  if (!playedBefore(lines, Date.UTC(2025, 2, 15))) return lines;
  const out = [];
  for (const [i, line] of lines.entries()) {
    const [, user, move] = /^\|cant\|([^|]+)\|move: Heal Block\|([^|]+)$/.exec(line) || [];
    const target = user && /^\|-fail\|([^|]+)\|heal$/.exec(lines[i + 1])?.[1];
    if (target && target !== user && out.at(-1) === `|move|${user}|${move}||[still]`) {
      out[out.length - 1] = `|move|${user}|${move}|${target}`;
    } else out.push(line);
  }
  return out;
}

// A Pollen Puff at an ally with all its HP said that it is immune, until 9 March 2025.
const full = lines => lines.filter((line, i) => {
  const [, user, ally] = /^\|move\|(p\d)[a-d]: [^|]*\|Pollen Puff\|(p\d[a-d]: [^|]*)/.exec(lines[i - 1]) || [];
  return !(ally?.startsWith(user) && line === `|-immune|${ally}`);
});

// Supersweet Syrup was announced twice in a row for a while.
function syrupOnce(lines) {
  return lines.filter((line, i) => !(/^\|-ability\|[^|]*\|Supersweet Syrup$/.test(line) && lines[i + 1] === `${line}|boost`));
}

// Before cb5bbe819 either protection could speak first. Keep the
// ability for the set reader and supply today's failure only when the
// same holder also showed the item during that uninterrupted stay.
function bothProtected(lines) {
  if (!playedBefore(lines, Date.UTC(2024, 10, 27, 20, 7, 53)) ||
      !lines.some(l => /^\|-(?:fail|enditem)\|.*Clear Amulet/.test(l)) ||
      lines.some(l => /^\|-(?:fieldstart|fieldend)\|move: Magic Room/.test(l))) return lines;
  return lines.flatMap((line, i) => {
    const who = /^\|-fail\|([^|]+)\|unboost\|(?:Attack|atk)\|\[from\] ability: (?:Inner Focus|Oblivious|Own Tempo|Scrappy)\|\[of\] \1$/.exec(line)?.[1];
    if (!who) return line;
    const item = `|-fail|${who}|unboost|[from] item: Clear Amulet|[of] ${who}`;
    if (lines[i + 1] === item) return line;
    for (const step of [-1, 1]) {
      for (let j = i + step; lines[j] !== undefined; j += step) {
        const other = lines[j];
        if (other === item || step > 0 && other.startsWith(`|-enditem|${who}|Clear Amulet|`)) return [line, item];
        if (other.startsWith('|swap|') || HANDED_ON.test(other)) break;
        if (/^\|(?:switch|drag|replace|faint|-item|-enditem)\|/.test(other) &&
            other.split('|')[2]?.slice(0, 3) === who.slice(0, 3)) break;
      }
    }
    return line;
  });
}

// Of the two abilities a Skill Swap gave, the one of its user started first, until 6 February 2026.
function givenFirst(lines) {
  const out = lines.slice();
  for (const [i, line] of lines.entries()) {
    // Between allies it names neither ability.
    const [, user, one, two, target] = /^\|-activate\|([^|]*)\|move: Skill Swap\|([^|]*)\|([^|]*)\|\[of\] ([^|]*)$/.exec(line) || [];
    // A reaction to the first ability (for example a stat drop)
    // is not a second start, even if it announces the other ability.
    if (!user || two && !Dex.abilities.get(two).onStart) continue;
    // Items and abilities waiting for the move follow both starts.
    let end = from(lines, i + 1, l => {
      if (!l.startsWith('|-') || OVER.test(l)) return false;
      const item = usedOnBoost(l)?.[2];
      return !item || !WAITING.some(use => use.item === item);
    });
    const mover = /^\|(?:move|cant)\|([^|]*)/.exec(lines[end])?.[1];
    if (mover) end = beforeMoving(lines, end, mover);
    // A copy names its holder directly. A blocked drop is part of the other
    // ability's announcement, even when it names the one that blocked it.
    const startOf = (who, ability) => lines.findIndex((x, k) => k > i && k < end && (
      x.startsWith(`|-ability|${who}|${ability}`) || x.startsWith(`|-start|${who}|ability: ${ability}`) ||
      x === `|-activate|${who}|ability: ${ability}` ||
      x.includes(`|[from] ability: ${ability}`) && (x.startsWith(`|-copyboost|${who}|`) ||
        !x.startsWith('|-fail|') && inTodaysWords(x).endsWith(`|[of] ${who}`))));
    const [first, second] = [startOf(user, one), startOf(target, two)];
    // What the two had before ended ahead of both.
    const begun = from(lines, i + 1, line => line === SWAP_HINT || /^\|-end\|.*\|\[silent\]$/.test(line));
    if (first !== begun || second <= first) continue;
    // Identical abilities on allies can affect the same holders twice.
    // The later change can hit a limit. Keep the effects in sequence.
    if (user.slice(0, 2) === target.slice(0, 2) && lines[first].startsWith('|-ability|') &&
        lines[first].replace(`|${user}|`, `|${target}|`) === lines[second]) {
      [out[first], out[second]] = [lines[second], lines[first]];
    } else out.splice(first, end - first, ...lines.slice(second, end), ...lines.slice(first, second));
  }
  return out;
}

// Until 24 November 2026 a Jaw Lock still held the one of the two that could be, beside a Ghost
// or one held already. Today it then holds neither.
const HELD_ALONE = Date.UTC(2026, 10, 25);
function bitten(lines) {
  if (!playedBefore(lines, HELD_ALONE)) return lines;
  const told = new Map(), earlier = new Map(), joined = new Set();
  for (const [i, line] of lines.entries()) {
    // A rejoined pair stays together even if the original foe
    // leaves. Follow both occupied slots until either one leaves.
    if (joined.size && /^\|(?:switch|drag|faint|replace|swap)\|/.test(line)) {
      const [, kind, who, to] = line.split('|'), slot = who.slice(0, 3), other = slot.slice(0, 2) + 'abcd'[to];
      for (const pair of joined) {
        if (kind === 'swap') {
          for (const [k, at] of pair.entries()) pair[k] = at === slot ? other : at === other ? slot : at;
        } else if (pair.includes(slot)) joined.delete(pair);
      }
    }
    if (!/^\|move\|[^|]*\|Jaw Lock\|/.test(line)) continue;
    const [, , user, , target] = line.split('|');
    const held = [];
    for (let k = i + 1; k < lines.length && !OVER.test(lines[k]); k++) {
      if (/^\|-activate\|[^|]*\|trapped$/.test(lines[k])) held.push(k);
    }
    // A repeat hit without an announcement leaves the earlier one pending.
    if (!held.length) continue;
    const previous = earlier.get(user);
    earlier.delete(user);
    if (held.length !== 1) continue;
    const [at] = held;
    told.set(at, []);
    const pair = [user.slice(0, 3), target?.slice(0, 3)];
    if ([...joined].some(held => held.some(slot => pair.includes(slot)))) continue;
    // Two single announcements can become a pair. A user once
    // held alone can now bind a second foe. Conversely, if only the
    // foe was held, the original partner must have left between hits.
    const foe = lines[at] === `|-activate|${target}|trapped`;
    if (!foe && lines[at] !== `|-activate|${user}|trapped`) continue;
    earlier.set(user, { at, target, foe });
    if (!previous || previous.foe === foe) continue;
    const between = lines.slice(previous.at + 1, i);
    // The same foe can also become the second target after Terastallizing.
    const changed = foe && previous.target === target && between.find(l => l.startsWith(`|-terastallize|${target}|`));
    if (foe ? previous.target === target && !changed : previous.target !== target) continue;
    if (!foe && !between.some(l => ENTERED.test(l) || l.startsWith('|faint|'))) continue;
    // The second foe can enter the other slot after the first hit.
    // Only the user carried a hold across that entrance.
    const arrival = foe && previous.target?.slice(0, 3) !== target?.slice(0, 3) &&
      between.findLast(l => ENTERED.test(l) && l.split('|')[2] === target);
    if (between.some(l => l !== changed && l !== arrival && (EVOLVED.test(l) || /^\|(?:switch|drag|replace|swap|faint|-formechange)\|/.test(l) ||
        /\|(?:typechange|typeadd|trapped)(?:\||$)/.test(l)) && [user, target].includes(l.split('|')[2]))) continue;
    earlier.delete(user);
    joined.add(pair);
    told.set(at, foe ? [lines[previous.at], lines[at]] : [lines[at], lines[previous.at]]);
  }
  return told.size ? lines.flatMap((line, i) => told.get(i) || [line]) : lines;
}

// A published log can rename a player and a matching nickname
// only in the actor column. A self-target shows both spellings.
// Never rename a teammate who actually appeared under that name.
function namedPlayers(lines) {
  if (!lines.includes('|gametype|singles')) return lines;
  const pair = lines.find(l => /^\|move\|(p[12]a): [^|]+\|[^|]+\|\1: /.test(l) && l.split('|')[2] !== l.split('|')[4]);
  if (!pair) return lines;
  const [, , actor, , target] = pair.split('|');
  if (!lines.some(l => l.startsWith(`|player|${actor.slice(0, 2)}|${actor.slice(5)}|`)) ||
      lines.some(l => /^\|(?:switch|drag|replace)\|/.test(l) && l.split('|')[2] === target)) return lines;
  let active;
  return lines.map(line => {
    const p = line.split('|');
    if (/^(?:switch|drag|replace)$/.test(p[1]) && p[2].slice(0, 3) === actor.slice(0, 3)) active = p[2];
    if (active !== actor) return line;
    if (p[2] === actor && p.length === 4 && !p[3] && /^-(?:supereffective|resisted|crit)$/.test(p[1])) p.pop();
    if (p[1] === 'move' && p[4] === target) p[4] = actor;
    return p.map(field => field === '[of] ' + target ? '[of] ' + actor : field).join('|');
  });
}

// A room given its tournament's name after the battle began prints it there.
function named(lines) {
  const start = lines.indexOf('|start');
  return start < 0 ? lines : lines.filter((line, i) => i < start || !line.startsWith('|rated|'));
}

// Until 3 February 2026 even a voluntary switch caught on the way out
// revealed Illusion. A Pokemon leaving after its own move is still hit
// before Showdown sets beingCalledBack, so it still shows its name.
const CALLED_BACK = Date.UTC(2026, 1, 4);
function masked(lines) {
  if (!playedBefore(lines, CALLED_BACK)) return lines;
  let left = null, seen = null, lastMove = null;
  return lines.flatMap((line) => {
    if (/^\|(?:move|switch|drag|turn|upkeep)\|?/.test(line)) {
      const target = CAUGHT.exec(line)?.[1];
      left = target === lastMove ? null : target;
      seen = null;
      lastMove = line.startsWith('|move|') ? line.split('|')[2] : null;
    }
    const who = left && /^\|replace\|([^|]*)\|/.exec(line)?.[1];
    if (who?.slice(0, 3) === left?.slice(0, 3) && who) { seen = who; return []; }
    if (!seen) return [line];
    return line === `|-end|${seen}|Illusion` ? [] : [line.replaceAll(`|${seen}`, () => `|${left}`)];
  });
}

// Between Showdown 8d16eb4a1 and fd4eed59a the switch out announced
// the new forme but the first return lost the ability message. Only
// restore what that earlier change and the returning details both name.
function returned(lines) {
  if (!playedBefore(lines, Date.UTC(2023, 0, 26)) || playedBefore(lines, Date.UTC(2023, 0, 9))) return lines;
  const waiting = new Set(), out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    out.push(line);
    const [, kind, who, details] = line.split('|');
    if (kind === 'poke' && details && Object.values(Dex.species.get(details.split(',')[0]).abilities).includes('Illusion')) return lines;
    if (!who || !details || !['detailschange', 'switch', 'drag'].includes(kind)) continue;
    const name = details.split(',')[0], key = who.replace(/^(p[12])[ab]/, '$1') + '|' + name;
    if (kind === 'detailschange') {
      const species = Dex.species.get(name);
      if (species.forme && species.abilities[0] === 'Zero to Hero') waiting.add(key);
    } else if (waiting.delete(key)) {
      const shown = `|-activate|${who}|ability: Zero to Hero`;
      // The first return starts the ability after entry damage.
      while (lines[i + 1]?.startsWith(`|-damage|${who}|`) && !lines[i + 1].includes('|0 fnt')) out.push(lines[++i]);
      const next = lines[i + 1];
      if (!lines.includes(shown) && OVER.test(next) && !ENTERED.test(next)) out.push(shown);
    }
  }
  return out;
}

// Until Showdown 8d16eb4a1 (9 January 2023) an ability that speaks up as its holder
// switches in did so before the hazards there. Now one that they knock out says nothing.
function spokenFirst(lines) {
  if (!playedBefore(lines, Date.UTC(2023, 0, 10))) return lines;
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    const [, who, ability] = /^\|-activate\|(p[1-4][a-d]: [^|]+)\|ability: ([^|]+)$/.exec(out[i]) || [];
    if (!who || !Dex.abilities.get(ability).onSwitchIn) continue;
    let end = i + 1;
    while (['-damage', '-status', '-activate', '-unboost'].some(kind => out[end]?.startsWith(`|${kind}|${who}|`)) && !/\|\[from\] (?:item|ability): /.test(out[end])) end++;
    const [shown] = out.splice(i, 1);
    if (!out[end - 2].includes('|0 fnt')) out.splice(end - 1, 0, shown);
  }
  return out;
}

// Until feb9974e6 (16 June 2023, a little later on the tournament server) a move that
// leaves a hazard where it hits did so before anything answered the hit.
// Until ff257f62d (31 July 2023) one that ends the terrain did that before them as well.
function hazardFirst(lines) {
  const lays = playedBefore(lines, Date.UTC(2023, 5, 19)), ends = playedBefore(lines, Date.UTC(2023, 7, 2));
  if (!lays && !ends) return lines;
  const out = [...lines], answers = line => line.split('|').slice(2).some(part => {
    const name = part.replace(/^(?:\[from\] ?)?(?:(?:ability|item): )?/, '');
    return [Dex.abilities.get(name), Dex.items.get(name)].some(effect => effect.exists && (effect.onDamagingHit || effect.onSourceDamagingHit));
  });
  let target;
  for (let i = 0; i < out.length; i++) {
    if (NEXT_ACTION.test(out[i])) {
      const [, move, aim] = /^\|move\|[^|]*\|([^|]*)\|(p[1-4])[a-d]: /.exec(out[i]) || [];
      target = aim && Dex.moves.get(move).onAfterHit && aim;
    }
    if (!target || !(lays && out[i].startsWith(`|-sidestart|${target}: `) || ends && /^\|-fieldend\|(?:move: )?[^|]* Terrain$/.test(out[i]))) continue;
    let end = i + 1;
    for (let at = end; out[at] && (out[at].startsWith('|replace|') || !NEXT_ACTION.test(out[at])); at++) if (answers(out[at])) end = at + 1;
    // What such an ability does to stats or to a side has lines of its own.
    while (end > i + 1 && /^\|-(?:boost|unboost|sidestart)\|/.test(out[end])) end++;
    out.splice(end - 1, 0, ...out.splice(i, 1));
    target = undefined;
  }
  return out;
}

// Until 140dc9b38 (22 December 2022, a little later on the tournament server) Tidy Up raised its user's stats first, then
// cleared each kind of hazard off both sides, naming itself every time, and a Substitute last.
function tidied(lines) {
  const out = [...lines];
  for (const [end, line] of lines.entries()) {
    const who = /^\|-activate\|([^|]*)\|move: Tidy Up$/.exec(line)?.[1], start = who ? lines.slice(0, end).findLastIndex(line => line.startsWith(`|move|${who}|Tidy Up|`)) + 1 : 0;
    const done = lines.slice(start, end), rises = done.filter(line => line.startsWith(`|-boost|${who}|`));
    if (!start || !rises.length) continue;
    const clears = side => done.filter(line => line.startsWith('|-sideend|') && line.startsWith(`|-sideend|${who.slice(0, 2)}: `) === side).map(line => line.split('|', 4).join('|'));
    const today = [...done.filter(line => /^\|-end\|[^|]*\|Substitute/.test(line)), ...clears(true), ...clears(false)];
    if (today.length + rises.length === done.length) out.splice(start, done.length + 1, ...today, line, ...rises);
  }
  return out;
}

// Until Showdown 6513f4b18 a hit by a move that ignores an immunity could be called critical,
// effective or resisted where an ability then took all of it (Disguise against Mind's Eye).
function takenWhole(lines) {
  if (!playedBefore(lines, Date.UTC(2025, 4, 31, 7, 28, 46))) return lines;
  return lines.filter((line, i) => {
    const who = /^\|-(?:crit|supereffective|resisted)\|([^|]*)$/.exec(line)?.[1];
    if (!who) return true;
    const next = lines.slice(i + 1).find(line => NEXT_ACTION.test(line) || ['-activate', '-damage'].some(kind => line.startsWith(`|${kind}|${who}|`)));
    return !Dex.abilities.get(/^\|-activate\|[^|]*\|ability: ([^|]*)$/.exec(next)?.[1]).onCriticalHit;
  });
}

// A Terastallized Pokemon was also given its type in a line that nobody saw, each time it
// came in and at the end of a turn, until 21 December 2022. The switch
// details followed on 27 December (a9933742e). Some tournament games
// still lack them through 8 January.
// A missing type can then also mean someone else in disguise.
function crowned(lines) {
  if (!playedBefore(lines, Date.UTC(2023, 0, 9))) return lines;
  const early = playedBefore(lines, Date.UTC(2022, 11, 22));
  const changed = new Map(), id = who => who?.replace(/^(p[1-4])[a-d]/, '$1');
  if (!early) {
    const entrants = new Map();
    for (const line of lines) {
      const [, kind, who, details] = line.split('|');
      if (kind === 'poke') {
        const species = Dex.species.get(details.split(',')[0]);
        if (!species.exists || Object.values(species.abilities).includes('Illusion')) return lines;
      }
      if (kind === 'detailschange' && entrants.has(id(who))) entrants.set(id(who), details.split(',')[0]);
      if (!['switch', 'drag'].includes(kind)) continue;
      const name = id(who), mon = details.split(',')[0];
      if (entrants.has(name) && entrants.get(name) !== mon) return lines;
      entrants.set(name, mon);
    }
  }
  return lines.flatMap((line) => {
    const [, kind, who, what, , silent] = line.split('|');
    if (kind === '-terastallize') changed.set(id(who), what);
    if (kind === 'faint') changed.delete(id(who));
    const type = changed.get(id(who));
    if (early && type && kind === '-start' && what === 'typechange' && silent === '[silent]') return [];
    return type && ['switch', 'drag'].includes(kind) && !what.includes(', tera:') ? [line.replace(`|${what}|`, `|${what}, tera:${type}|`)] : [line];
  });
}

// Until 7bb2fd186 slot effects belonged to a side. A pair of
// adjacent delayed attacks or heals has two possible readings. Match the first
// announcement Showdown makes, leaving it to reproduce every line of
// both effects. Never move an HP line without its own target and effect.
export function delayedOrder(header, lines) {
  if (!Array.isArray(header) || !header.includes('|gametype|singles') && !(header.includes('|gen|9') && header.includes('|gametype|doubles'))) return;
  const heals = header.includes('|gen|3');
  if (!heals && !header.includes('|gen|9')) return;
  const stamp = Number(header.find(l => /^\|t:\|[1-9]\d{8,}$/.test(l))?.slice(4));
  const singles = header.includes('|gametype|singles');
  const grouped = stamp * 1000 >= SLOT_ORDER;
  const immediate = !heals && stamp * 1000 < Date.UTC(2025, 4, 15, 18, 39, 46);
  const lateCopy = stamp * 1000 < Date.UTC(2025, 4, 25, 19, 57, 58);
  if (!(stamp > 0) || grouped && (heals || !singles && !lateCopy || stamp * 1000 >= STIRRED)) return;
  // Before 3db46c58e a cure or ejection could interrupt the move
  // while a copy waited. Today both wait for AfterMove. Only trade
  // adjacent items, each with all its own announcements.
  function boostItem(i) {
    const [, who, item] = usedOnBoost(lines[i]) || [];
    if (!who || !Dex.items.get(item).onAnyAfterMove) return;
    const use = WAITING.find(use => use.item === item);
    if (use) return { who, item, end: from(lines, i + 1, line => use.then(line, who)) };
  }
  function afterFaint(i, who) {
    if (lines[i] !== `|faint|${who}`) return i;
    const [, kind, holder, name, tag] = lines[i + 1]?.split('|') || [];
    return i + (kind === '-end' && holder === who && tag === '[silent]' && Dex.abilities.get(name).condition?.onEnd ? 2 : 1);
  }
  function effect(i) {
    const healed = recipient(lines[i]);
    if (healed) return { who: healed, end: i + 1 };
    if (heals) return;
    // When one slot is empty its entire attack is one hint. In singles
    // the other attack identifies the occupied slot.
    const missed = /^\|-hint\|([^|]+) did not hit because the target is fainted\.$/.exec(lines[i]);
    if (singles && missed && Dex.moves.get(missed[1]).flags.futuremove) return { who: '', end: i + 1 };
    const [, who, move] = /^\|-end\|(p[12][ab]: [^|]+)\|move: (.+)$/.exec(lines[i]) || [];
    if (!who || !Dex.moves.get(move).flags.futuremove) return;
    if (lines[i + 1] === `|-immune|${who}`) return { who, end: i + 2 };
    let end = from(lines, i + 1, line => /^\|-(?:resisted|supereffective|crit)\|/.test(line) && line.split('|')[2] === who);
    const sub = lines[end] === `|-activate|${who}|move: Substitute|[damage]` || lines[end] === `|-end|${who}|Substitute`;
    if (!sub && (!lines[end]?.startsWith(`|-damage|${who}|`) || lines[end].includes('|[from]'))) return;
    // A hit can announce the target's ability and consume its item
    // before the other slot resolves, even behind a substitute.
    const event = sub ? 'onAfterSubDamage' : 'onDamagingHit';
    end = from(lines, end + 1, line => {
      const [, kind, holder, name, attack, source] = line.split('|');
      if (holder !== who) return false;
      if (kind === '-enditem') return !attack && Dex.items.get(name)[event];
      return kind === '-start' && attack === move && source?.startsWith('[from] ability: ') &&
        Dex.abilities.get(source.slice('[from] ability: '.length))[event];
    });
    // A Berry can be eaten between hits. Carry its own heal with it.
    const [, kind, holder, name, tag] = lines[end]?.split('|') || [];
    if (!sub && kind === '-enditem' && holder === who && tag === '[eat]' && Dex.items.get(name).onEat &&
        lines[end + 1]?.startsWith(`|-heal|${who}|`) && lines[end + 1].endsWith(`|[from] item: ${name}`)) end += 2;
    return { who, end: afterFaint(end, who) };
  }
  const pairs = [];
  let hitEnd, restarted = false;
  for (let i = 0; i < lines.length; i++) {
    // Before 7bb2fd186 Trace waited for Update after suppression
    // ended. An ally's field therefore appeared first at any Speed.
    if (!singles && !grouped && /^\|-end\|[^|]+\|ability: Neutralizing Gas$/.test(lines[i]) &&
        /^\|-(?:fieldstart|weather)\|[^|]+\|\[from\] ability: [^|]+\|\[of\] /.test(lines[i + 1])) {
      const field = lines[i + 1].split('|[of] ')[1], copy = lines[i + 2];
      const [, who, ability] = COPIED.exec(copy) || [];
      if (who && who !== field && who.slice(0, 2) === field.slice(0, 2) &&
          copy.includes('|[from] ability: Trace|') && !Dex.abilities.get(ability).onStart) {
        pairs.push([i + 1, i + 2, i + 3]);
        restarted = true;
        i += 2;
        continue;
      }
    }
    if (immediate && lines[i].startsWith('|-enditem|')) {
      const a = boostItem(i), b = a && boostItem(a.end);
      if (b && a.who !== b.who && a.item !== b.item && lines.slice(0, i).findLast(l => OVER.test(l))?.startsWith('|move|')) {
        pairs.push([i, a.end, b.end]);
        i = b.end - 1;
        continue;
      }
    }
    // Expiring a condition used to leave its faint queued until after
    // upkeep. A delayed hit now runs a residual callback (a8cdef75c),
    // and even a silent callback after a countdown can flush the queue
    // (3db46c58e, 3d4f34e78). Only the upkeep marker can move.
    if (singles && !heals && lines[i] === '|upkeep' && lines[i + 1]?.startsWith('|faint|')) {
      const who = lines[i + 1].slice(7);
      const recoil = stamp * 1000 < Date.UTC(2024, 11, 2) &&
        lines[i - 1] === `|-damage|${who}|0 fnt|[from] item: Life Orb` &&
        hitEnd === i - 1;
      if (recoil || lines[i - 1] === `|-start|${who}|perish0`) pairs.push([i, i + 1, afterFaint(i + 1, who)]);
      continue;
    }
    // Between 7bb2fd186 and 0f663cd46 an item copying a boost from
    // Terastallization waited until the first move ended. Never move
    // it past another boost, and require Showdown to print the same copy.
    if (grouped) {
      if (!lateCopy) continue;
      const [, foe] = /^\|-terastallize\|(p[12][ab]: [^|]+)\|/.exec(lines[i]) || [];
      if (!foe) continue;
      const boost = from(lines, i + 1, l => l.startsWith(`|detailschange|${foe}|`) || l.startsWith(`|-ability|${foe}|`));
      const [, kind, who, stat, amount] = lines[boost]?.split('|') || [];
      if (kind !== '-boost' || who !== foe) continue;
      // Either partner can hold the item. The other side can also
      // Terastallize before the first move, without a second boost.
      const start = boost + 1;
      const move = start + Number(lines[start]?.startsWith('|-terastallize|'));
      if (!lines[move]?.startsWith('|move|')) continue;
      const used = from(lines, move + 1, l => /^\|-(?:supereffective|resisted|crit|damage|start|status|miss)\|/.test(l));
      const [, holder, item] = usedOnBoost(lines[used]) || [];
      if (holder && holder[1] !== foe[1] && Dex.items.get(item).onAnyAfterTerastallization &&
          lines[used + 1] === `|-boost|${holder}|${stat}|${amount}|[from] item: ${item}`) pairs.push([start, used, used + 2]);
      continue;
    }
    if (!/^\|-(?:heal|end|hint)\|/.test(lines[i])) continue;
    const a = effect(i), b = a && effect(a.end);
    hitEnd = b?.end ?? a?.end;
    if (!b || a.who.slice(0, 3) === b.who.slice(0, 3)) continue;
    pairs.push([i, a.end, b.end]);
    i = b.end - 1;
  }
  if (!pairs.length) return;
  const align = printed => {
    let aligned = lines;
    for (const [i, mid, end] of pairs) {
      if (printed[i] !== lines[mid]) continue;
      if (aligned === lines) aligned = lines.slice();
      aligned.splice(i, end - i, ...lines.slice(mid, end), ...lines.slice(i, mid));
    }
    return aligned;
  };
  align.unknownSpeed = restarted;
  return align;
}

// Of several that came in at once, each had all its effects before the next one until 28
// January 2025, its ability before its item. Today some wait for those of everyone: the
// stat items and the Core or School of a Minior or Wishiwashi, then a Hospitality, a
// Costar or a Protosynthesis and what the weather makes of a forme, then a Booster Energy, and
// a Berry triggered by the entrance comes last.
export const SWITCHES_TOGETHER = Date.UTC(2025, 0, 29);
const RETURNED_FACE = /^\|detailschange\|([^|]*)\|Eiscue(?:,|$)/;
const ENTRY_FORME = /^\|-formechange\|([^|]*)\|.*\|\[from\] ability: (?:Shields Down|Schooling)/;
const HELD_BACK = [
  [1, /^\|-enditem\|([^|]*)\|(?:Electric|Grassy|Misty|Psychic) Seed(?:\||$)/, /^\|-(?:un)?boost\|([^|]*)\|.*\|\[from\] item: \w+ Seed/, true],
  [1, /^\|-enditem\|([^|]*)\|Room Service$/, /^\|-(?:un)?boost\|([^|]*)\|.*\|\[from\] item: Room Service$/],
  [1, ENTRY_FORME],
  [1, /^\|-start\|([^|]*)\|typechange\|.*\|\[from\] ability: Mimicry/, null, true],
  [2, /^\|-formechange\|([^|]*)\|.*\|\[from\] ability: (?:Forecast|Flower Gift)/, null, true],
  [2, /^\|-heal\|.*\|\[from\] ability: Hospitality\|\[of\] ([^|]*)/],
  [2, /^\|-activate\|([^|]*)\|ability: Ice Face$/, RETURNED_FACE, true],
  [2, /^\|-activate\|[^|]*\|ability: Commander\|\[of\] ([^|]+)$/, /^\|-boost\|([^|]+)\|\w+\|\d+$/],
  [2, /^\|-copyboost\|([^|]*)\|.*\|\[from\] ability: Costar$/],
  [2, /^\|-activate\|([^|]*)\|ability: (?:Protosynthesis|Quark Drive)$/, /^\|-start\|([^|]*)\|(?:protosynthesis|quarkdrive)/, true],
  [3, /^\|-enditem\|([^|]*)\|Booster Energy$/, /^\|-(?:activate|start)\|([^|]*)\|(?:ability: (?:Protosynthesis|Quark Drive)|protosynthesis|quarkdrive)/],
  [4, /^\|-enditem\|([^|]*)\|[^|]* Berry\|\[eat\]$/, /^\|-(?:heal|boost|curestatus|start)\|([^|]*)\|/],
];
// Before Showdown 7bb2fd186 the item waited until no runSwitch
// remained. Today it can race an ability at the same priority. Keep
// its messages together, after those abilities in either speed order.
const [, energy, activation] = HELD_BACK.find(([rank]) => rank === 3);
export const delayedEnergy = lines => playedBefore(lines, SWITCHES_TOGETHER) &&
  lines.some(line => energy.test(line)) && lines.some(line => HELD_BACK.some(([rank, first]) => rank === 2 && first.test(line)));
const energyEnd = (log, at, who) => from(log, at + 1, line =>
  [activation, HANDED_ON].some(re => re.exec(line)?.[1] === who));
export function printEnergyLast(log, at) {
  const later = [];
  for (let i = at; i < log.length; i++) {
    const who = energy.exec(log[i])?.[1];
    if (!who) continue;
    later.push(...log.splice(i, energyEnd(log, i, who) - i));
    i--;
  }
  // The earlier log waits for entry abilities. The items that
  // waited() places after those announcements still come last.
  if (later.length) {
    const end = from(log, at, line => {
      const item = usedOnBoost(line)?.[2];
      return !item || !WAITING.some(use => use.item === item);
    });
    log.splice(end, 0, ...later);
  }
}
// Before the single switch-in event (7bb2fd186), an entrant
// could spend its energy before the next switch. An item set off
// when suppression ended also used to go off immediately, before
// 3db46c58e. Both now wait for the departing Pokémon's replacement.
function afterSuppression(lines) {
  if (!playedBefore(lines, Date.UTC(2025, 4, 17))) return lines;
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    const leaving = /^\|-end\|(p[12][ab]): [^|]+\|ability: Neutralizing Gas$/.exec(out[i])?.[1];
    if (!leaving) continue;
    const at = from(out, i + 1, l => l.startsWith('|-'));
    if (!out[at]?.startsWith('|switch|' + leaving + ': ')) continue;
    // Before 7bb2fd186 both uses could wait for Update. A holder
    // already on the field now goes before the new item's Start.
    const entrant = out[at].split('|')[2];
    if (at === i + 1 && playedBefore(lines, SWITCHES_TOGETHER) && energy.exec(out[at + 1])?.[1] === entrant) {
      const next = energyEnd(out, at + 1, entrant), other = energy.exec(out[next])?.[1];
      if (other && !out[i - 1]?.startsWith('|switch|' + other + '|')) {
        out.splice(at + 1, 0, ...out.splice(next, energyEnd(out, next, other) - next));
      }
    }
    const holder = energy.exec(out[i + 1])?.[1];
    if (holder && playedBefore(lines, SWITCHES_TOGETHER) &&
        out[i - 1]?.startsWith('|switch|' + holder + '|') &&
        out.slice(i + 2, at).every(l => activation.exec(l)?.[1] === holder)) {
      out.splice(i + 1, 0, ...out.splice(at, 1));
      continue;
    }
    const [, by, item] = usedOnBoost(out[at - 1]) || [];
    if (!item || !Dex.items.get(item).onAnySwitchIn || !out.slice(i, at).some(l => l.startsWith(`|-unboost|${by}|`))) continue;
    const next = from(out, at + 1, l => /^\|(?:$|t:\|)/.test(l));
    if (!out[next]?.startsWith('|switch|' + by.slice(0, 3) + ': ')) continue;
    // The first entrant can announce its weather before the item
    // now, even if the old log printed it after the forced switch.
    const weather = WEATHER.exec(out[next + 1])?.[1] === out[at].split('|')[2] ? out.splice(next + 1, 1) : [];
    out.splice(at - 1, 2, out[at], ...weather, out[at - 1]);
  }
  return out;
}
function hosted(lines) {
  if (!playedBefore(lines, SWITCHES_TOGETHER)) return lines;
  // Until 077d3e5f0 the activation named only the user. The
  // following boosts name its partner, whose entry can come first.
  const out = lines.map((line, i) => {
    const who = /^\|-activate\|(p[12][ab]: [^|]+)\|ability: Commander$/.exec(line)?.[1];
    const ally = who && /^\|-boost\|(p[12][ab]: [^|]+)\|/.exec(lines[i + 1])?.[1];
    return ally && ally[1] === who[1] && ally[2] !== who[2] ? `${line}|[of] ${ally}` : line;
  });
  for (let at = 1; at < out.length; at++) {
    if (!out[at].startsWith('|-') || !ENTERED.test(out[at - 1])) continue;
    const entered = new Set();
    // The simulator updates the visible types for the next turn
    // after all the entry effects have finished.
    let end = from(out, at, line => RETURNED_FACE.test(line) ||
      line.startsWith('|-') && !line.startsWith('|-singleturn|') && !EVOLVED.test(line) && !OVER.test(line) &&
      !/^\|-start\|[^|]*\|typechange\|[^|]*\|\[silent\]$/.test(line));
    const mover = /^\|(?:move|cant)\|([^|]*)/.exec(out[end])?.[1];
    if (mover) end = Math.max(at, beforeMoving(out, end, mover));
    end = beforeLeaving(out, end, out[end], at);
    for (let k = at - 1; ENTERED.test(out[k]); k--) entered.add(out[k].split('|')[2]);
    // Before 7bb2fd186 a lead could be replaced before another
    // lead's item or change of forme. Finish the original entries
    // together, leaving the replacement's own effects with it.
    if (entered.size === 4) {
      const next = from(out, end, l => /^\|(?:$|t:\|)/.test(l));
      const slot = /^\|switch\|(p[12][ab]): /.exec(out[next])?.[1];
      if (slot && out.slice(at, end).some(l => {
        const [, who, item] = usedOnBoost(l) || [];
        return who?.startsWith(slot + ': ') && Dex.items.get(item).onAnySwitchIn;
      })) {
        for (let j = next + 1; out[j]?.startsWith('|-'); j++) {
          const holder = energy.exec(out[j])?.[1];
          const who = holder || ENTRY_FORME.exec(out[j])?.[1];
          if (!entered.has(who) || who.startsWith(slot + ': ')) continue;
          const after = holder ? energyEnd(out, j, who) : j + 1;
          out.splice(end, 0, ...out.splice(j, after - j));
          end += after - j;
          j = after - 1;
        }
      }
    }
    // A hazard knockout finishes, including the silent end of the
    // entrant's ability, before the held-back effects of the others.
    const fallen = /^\|faint\|(.+)$/.exec(out[end])?.[1];
    if (entered.has(fallen) && out[end - 1].startsWith(`|-damage|${fallen}|0 fnt`)) {
      end = from(out, end + 1, line => line.startsWith(`|-end|${fallen}|`) && line.endsWith('|[silent]'));
    }
    const ranks = [[], [], [], [], []];
    // What the weather or the terrain itself set off came right after it, as it does today.
    let roused = false, onArrival = true;
    for (let i = at; i < end; i++) {
      // A holder already on the field uses its energy on Update,
      // after the entrants' items. End the switch group before it.
      const waiting = energy.exec(out[i])?.[1];
      if (waiting && !entered.has(waiting)) {
        end = i;
        break;
      }
      const held = HELD_BACK.find(([, first]) => entered.has(first.exec(out[i])?.[1])), [rank, first, rest] = held && !(roused && held[3]) ? held : [0];
      const guest = out[i].split('|')[2], who = first?.exec(out[i])[1];
      const hurt = first && HAS_HP.test(out[i]) && out.slice(i + 1, end).some(line => HAS_HP.test(line) && line.split('|')[2] === guest);
      // An immediate cure of a status just inflicted on entry still
      // precedes the ability announcements in today's simulator.
      const status = who && out[i - 1].startsWith(`|-status|${who}|`) && out[i - 1].split('|')[3];
      const cured = status && out[i + 1]?.startsWith(`|-curestatus|${who}|${status}|`) &&
        Dex.items.get(out[i].split('|')[3]).onAfterSetStatus;
      // An entrant already in range (for example after being revived)
      // can eat before the first hazard or ability, even today.
      onArrival &&= rank === 4 && !!Dex.items.get(out[i].split('|')[3]).onUpdate;
      // A copied ability starts inside the copy, even when the
      // original holder's own announcement now waits. Before
      // 3a67660d9 the effect came just before the copy message.
      const copy = rank && COPIED.exec(out[i + 1]);
      const copied = copy && copy[1] === who && out[i].includes(`|[from] ability: ${copy[2]}`) ||
        rank && out[i - 1].startsWith(`|-transform|${who}|`) && out[i].includes('|[from] ability: ');
      const into = ranks[onArrival || hurt || cured || copied ? 0 : rank];
      // If the heal now follows the ally's entry status, its HP
      // display carries that status too. An immediate cure cancels it.
      let line = out[i];
      if (held && !hurt && entered.has(guest) && line.startsWith('|-heal|')) {
        const last = out.slice(i + 1, end).findLast(l => l.startsWith(`|-status|${guest}|`) || l.startsWith(`|-curestatus|${guest}|`));
        if (last?.startsWith('|-status|')) line = line.replace(/(\|\d+\/\d+)\|/, `$1 ${last.split('|')[3]}|`);
      }
      into.push(line);
      while (rest && i + 1 < end && [rest, HANDED_ON].some(told => told.exec(out[i + 1])?.[1] === who)) into.push(out[++i]);
      roused = /^\|-(?:weather|fieldstart)\|/.test(out[i]) || roused && /^\|-(?:activate|start|enditem|boost)\|/.test(out[i]);
    }
    // What the weather or terrain of one roused in another before a third one's took its place is never roused today.
    for (const { groups: { who, ability } } of ranks[0].map(line => /^\|-end\|(?<who>[^|]*)\|(?<ability>Protosynthesis|Quark Drive)$/.exec(line)).filter(Boolean)) {
      const begun = ranks[2].findIndex(line => line === `|-activate|${who}|ability: ${ability}`);
      if (begun < 0) continue;
      ranks[2].splice(begun, 2);
      ranks[0].splice(ranks[0].indexOf(`|-end|${who}|${ability}`), 1);
    }
    // Older Update events could break a Speed tie again after
    // hazards. Today both phases use the same SwitchIn ordering.
    // Keep each item's messages together in the order of the hazards.
    if (entered.size === 2 && ranks[3].length) {
      // Different hazards can announce themselves by damage or an
      // activation. Ask Showdown if their callbacks have equal priority.
      const hazards = ranks[0].map(line => /^\|-(?:activate|damage)\|([^|]+)\|(?:move: |[^|]+\|\[from\] )([^|]+)$/.exec(line)).filter(Boolean);
      const events = hazards.map(([, , name]) => Dex.conditions.get(name))
        .filter(effect => effect.onSwitchIn).map(effect => Battle.prototype.resolvePriority({ effect }, 'onSwitchIn'));
      if (hazards.length === 2 && hazards[0][1] !== hazards[1][1] && events.length === 2 && !Battle.prototype.comparePriority(...events)) {
        const items = ranks[3], first = energy.exec(items[0])?.[1];
        const split = energyEnd(items, 0, first);
        if (first === hazards[1][1] && energy.exec(items[split])?.[1] === hazards[0][1]) {
          items.push(...items.splice(0, split));
        }
      }
    }
    const now = ranks.flat();
    out.splice(at, end - at, ...now);
    at += now.length;
  }
  return out;
}
const ENTERED = /^\|(?:switch|drag)\|/;
const HAS_HP = /^\|-(?:damage|heal|sethp)\|/;

// The breeds of a Paldean Tauros went by their types, and the first one by no name of its
// own, until 21 January 2023.
const BREED = { '-Fire': '-Blaze', '-Water': '-Aqua', '': '-Combat' };
function bred(lines) {
  return lines.map(line => line.replace(/^(\|(?:poke|switch|drag|replace)\|[^|]*\|Tauros-Paldea)(-Fire|-Water|)(?=[,|])/,
    (all, head, type) => head + BREED[type]));
}

// The preview leaves open which Greninja one is since 18 June 2023.
const LEFT_OPEN = Date.UTC(2023, 5, 19);
const leftOpen = lines => (playedBefore(lines, LEFT_OPEN) ? lines.map(line => line.replace(/^(\|poke\|[^|]*\|Greninja)(?=[,|])/, '$1-*')) : lines);

// The coins that a Pay Day or a Make It Rain scatters are only told of through Gen 4 since 12 December 2022.
const scattered = lines => (Number(lines.find(line => line.startsWith('|gen|'))?.slice(5)) > 4 ? lines.filter(line => !/^\|-fieldactivate\|move: (?:Pay Day|Make It Rain)$/.test(line)) : lines);

// The substitute of a Shed Tail says so since late December 2022.
const shed = lines => lines.map((line, i) =>
  /^\|-start\|[^|]*\|Substitute$/.test(line) && /^\|move\|[^|]*\|Shed Tail\|/.test(lines[i - 1]) ? `${line}|[from] move: Shed Tail` : line);

// Through Gen 5 nothing was said when a move that traps (Wrap) ended because its user had left,
// until 17 April 2025: it ends with the turn, after what else that costs or gives the one it held.
const FREED = Date.UTC(2025, 3, 18), OWN_END = /\|\[from\] (?:item: Leftovers|Leech Seed|brn|psn|tox|Nightmare|Curse)(?:\||$)/;
function freed(lines) {
  const gen = Number(lines.find(line => line.startsWith('|gen|'))?.slice(5));
  if (!Number.isInteger(gen) || gen < 1 || gen > 5) return lines;
  const silentExit = playedBefore(lines, FREED);
  if (!silentExit && !lines.some(line => line.startsWith('|-activate|') && line.includes('|[of] '))) return lines;
  const held = new Map(), out = [], place = who => String(who).split(':')[0];
  let acted = 0;
  for (const [i, line] of lines.entries()) {
    const [, kind, who, what, of] = line.split('|');
    // Its user can leave before the very first residual damage line.
    if (kind === '-activate' && what?.startsWith('move: ') && of?.startsWith('[of] ') &&
        Dex.mod(`gen${gen}`).moves.get(what.slice(6)).volatileStatus === 'partiallytrapped') {
      held.set(who, { what: what.slice(6), by: of.slice(5), left: false });
    }
    // A new volatile can release the target before the end of the turn.
    // Ask which starts print that release, even after the trapper left.
    if (kind === '-start' && held.has(who) && !lines[i + 1]?.startsWith(`|-end|${who}|`)) {
      const start = Dex.mod(`gen${gen}`).conditions.get(what).onStart;
      if (String(start).includes('[partiallytrapped]')) {
        out.push(line, `|-end|${who}|${held.get(who).what}|[partiallytrapped]|[silent]`);
        held.delete(who);
        continue;
      }
    }
    if (kind === '-end' && line.includes('|[partiallytrapped]')) held.delete(who);
    if (['switch', 'drag', 'faint'].includes(kind)) {
      for (const [one, trap] of held) {
        if (place(one) === place(who)) held.delete(one);
        else if (place(trap.by) === place(who)) trap.left = true;
      }
    }
    if (['move', 'switch', 'drag', 'cant', 'faint'].includes(kind)) acted = out.length;
    if (silentExit && kind === 'upkeep') for (const [one, { what, left }] of held) {
      if (!left) continue;
      const last = out.findLastIndex((line, k) => k > acted && line.split('|')[2] === one && OWN_END.test(line));
      // With no residual of its own, the old log cannot place the
      // release relative to the other side's last item heal.
      const loose = last < 0 && out.at(-1)?.split('|')[2] !== one && /^\|-heal\|[^|]*\|[^|]*\|\[from\] item: /.test(out.at(-1));
      out.splice(last < 0 ? out.length : last + 1 + /^\|-heal\|.*\|\[silent\]$/.test(out[last + 1] || ''), 0, `|-end|${one}|${what}|[partiallytrapped]|[silent]${loose ? '|[unplaced]' : ''}`);
      held.delete(one);
    }
    out.push(line);
  }
  return out;
}

function fallen(lines) {
  // A Destiny Bond used to announce itself even when the attacker
  // had already fainted. In doubles the preceding faint can instead
  // be a partner. Check that the Pokémon using the move fell first.
  if (lines.includes('|gen|9')) {
    const singles = lines.includes('|gametype|singles');
    for (let i = 2; i < lines.length; i++) {
      if (!lines[i].endsWith('|move: Destiny Bond')) continue;
      const holder = /^\|faint\|(.+)$/.exec(lines[i - 1])?.[1];
      if (!holder || lines[i] !== `|-activate|${holder}|move: Destiny Bond`) continue;
      // Contact damage can leave the attacker at zero before its
      // faint is announced. Since 437926906 that is enough.
      let before = lines[i - 2];
      if (/^\|detailschange\|.*\|\[silent\]$/.test(before)) before = lines[i - 3];
      const fallen = /^\|faint\|(.+)$/.exec(before)?.[1];
      if (!singles || !fallen) {
        const move = lines.slice(0, i - 2).findLast(l => /^\|(?:move|turn|switch)\|/.test(l));
        const source = fallen || /^\|-damage\|([^|]+)\|0 fnt(?:\||$)/.exec(before)?.[1];
        if (!source || source === holder || !move?.startsWith(`|move|${source}|`)) continue;
      }
      lines = lines.toSpliced(i--, 1);
    }
  }
  // Another server leaves out what a Pokemon without HP is, or tells its status instead.
  return lines.map(line => line.replace(/^(\|-damage\|[^|]*\|0)(?: (?:psn|tox|brn|par|slp|frz))?(?=\||$)/, '$1 fnt'));
}

// 085529d50 added the warning after a hit on 30 December 2022.
// Smogtours still omitted it on 9 January.
const RUSHED = Date.UTC(2023, 0, 10);
// Restoring the announcements does not restore when the modifier
// ended (085529d50), which stat it affected (6840c82e9), or the
// rounding of a substitute's cost (1d0750735).
export function oldDamageTurn(lines) {
  if (!playedBefore(lines, RUSHED)) return Infinity;
  let turn = 0;
  for (const line of lines) {
    if (line.startsWith('|turn|')) turn = Number(line.slice(6));
    if (line.startsWith('|-start|') && line.endsWith('|Substitute|[from] move: Shed Tail') &&
        playedBefore(lines, Date.UTC(2022, 11, 16, 3, 46, 28))) return turn;
    if (line.startsWith('|-singlemove|') && line.includes('|Glaive Rush|') ||
        line.startsWith('|-activate|') && line.endsWith('|ability: Supreme Overlord') &&
        playedBefore(lines, Date.UTC(2022, 11, 10))) return turn;
  }
  return Infinity;
}

function rushed(lines) {
  if (!playedBefore(lines, RUSHED) || lines.some(line => line.startsWith('|-singlemove|') && line.includes('|Glaive Rush|'))) return lines;
  let user = null, target = null;
  return lines.flatMap((line) => {
    const [, kind, who, what, on] = line.split('|');
    if (!line.startsWith('|-')) [user, target] = kind === 'move' && what === 'Glaive Rush' ? [who, on] : [];
    const hit = user && who === target && (kind === '-damage' && !line.includes('|[from] ') ||
      (kind === '-end' && what === 'Substitute' || kind === '-activate' && /\|Substitute\|.*\[damage\]/.test(line)));
    if (!hit) return [line];
    const told = `|-singlemove|${user}|Glaive Rush|[silent]`;
    user = null;
    return [line, told];
  });
}

// Showdown takes some signs out of a name after it has trimmed the name, which can leave blanks around
// it. No name can be given that way again: such a Pokemon goes by the name without them. And one named
// like a forme of its own species goes by that species, also where the forme came out after the battle.
function trimmed(lines) {
  const names = new Map();
  for (const line of lines) {
    const [, side, name, own] = /^\|(?:switch|drag|replace)\|(p[1-4])[a-d]: ([^|]*)\|([^|,]*)/.exec(line) || [], trim = name?.replace(/\s+/g, ' ').trim();
    const forme = trim && Dex.species.get(trim), itself = forme?.exists && forme.name.toLowerCase() === trim.toLowerCase() && forme.baseSpecies === Dex.species.get(own).baseSpecies;
    const now = itself ? forme.baseSpecies : trim;
    if (now && now !== name) names.set(`${side} ${name}`, now);
  }
  if (!names.size) return lines;
  return lines.map(line => line.split('|').map(part => part.replace(/^((?:\[of\] )?(p[1-4])[a-d]?: )(.*)$/, (all, head, side, name) => (names.has(`${side} ${name}`) ? head + names.get(`${side} ${name}`) : all))).join('|'));
}

// One server does not say that Dancer acts before the move it copies.
const danced = lines => lines.flatMap((line, i) => {
  const who = /^\|move\|([^|]*)\|.*\|\[from\] ?ability: Dancer(?:\||$)/.exec(line)?.[1], shown = `|-activate|${who}|ability: Dancer`;
  const since = who && lines.slice(lines.slice(0, i).findLastIndex(line => NEXT_ACTION.test(line)) + 1, i);
  return since && !since.includes(shown) ? [shown, line] : [dancedAlong(lines, i)];
});

// Until 24 November 2026 a move that only traps failed on a Ghost, without a word of whom it was
// meant for. Today it says that the Ghost is immune. One in disguise does not look like a Ghost:
// it is one where neither a Substitute nor an earlier hold explains that the move failed.
const ONLY_TRAPS = /^\|move\|([^|]*)\|(?:Block|Mean Look|Spider Web)\|\|(?:\[from\][^|]+\|)?\[still\]$/;
// The old type chart also stopped a hit from adding the volatile at
// all. A direct hit that adds it without checking trapping immunity
// now announces it even though the recipient can still switch.
let trappingHits;
function unheld(lines) {
  if (!playedBefore(lines, HELD_ALONE)) return lines;
  trappingHits ??= new Set(Dex.moves.all().filter(m => m.category !== 'Status' &&
    /addVolatile\(['"]trapped['"]/.test(m.onHit) && !/runTrappingImmunity/.test(m.onHit)).map(m => m.name));
  if (!lines.some(line => line.startsWith('|move|') && (ONLY_TRAPS.test(line) || trappingHits.has(line.split('|')[3])))) return lines;
  const gen = Number(lines.find(line => line.startsWith('|gen|'))?.slice(5)), field = new Map(), out = [...lines];
  if (!(gen >= 6)) return lines;
  const typesOf = name => Dex.species.get(name).types;
  const canTrap = foe => Pokemon.prototype.runTrappingImmunity.call({
    battle: { gen }, hasType: type => (foe.tera ? [foe.tera] : foe.types).includes(type),
  });
  const after = new Map();
  for (const [i, line] of lines.entries()) {
    const [, kind, who = '', what = '', to = ''] = line.split('|'), at = who.slice(0, 3), was = field.get(at);
    const came = kind === 'switch' || kind === 'drag';
    // Off-field forme changes after a knockout do not add another target.
    if (came || was && ['replace', 'detailschange', '-formechange'].includes(kind)) {
      const tera = /, tera:(\w+)/.exec(what)?.[1];
      const passed = /\|\[from\] (?:Baton Pass|Shed Tail)/.test(line);
      field.set(at, { who, types: typesOf(what.split(',')[0]), tera: tera || (came ? undefined : was?.tera), held: !came && was?.held, behind: (!came || passed) && was?.behind });
      if (came) for (const [other, foe] of field) {
        if (foe.held === at || foe.held === true && other[1] !== at[1]) foe.held = false;
      }
    } else if (kind === 'faint') {
      field.delete(at);
      for (const foe of field.values()) if (foe.held === at) foe.held = false;
    } else if (was && kind === '-activate' && what === 'trapped') {
      // A replacement in the trapper's other slot leaves the hold
      // intact. Keep its source when the move names both participants.
      const move = lines[i - 1]?.split('|');
      was.held = move?.[1] === 'move' && move[4] === who ? move[2].slice(0, 3) : true;
    } else if (kind === 'swap') {
      for (const foe of field.values()) if (foe.held) foe.held = true;
    } else if (was && ['-start', '-end'].includes(kind) && what === 'Substitute') was.behind = kind === '-start';
    else if (was && kind === '-terastallize') was.tera = what;
    else if (was && kind === '-transform') was.types = field.get(what.slice(0, 3))?.types || was.types;
    else if (was && kind === '-start' && what === 'typechange') was.types = to.split('/');
    else if (was && kind === '-start' && what === 'typeadd') was.types = [...was.types, to];
    if (kind === 'move' && trappingHits.has(what) && !line.includes('|[spread]')) {
      const foe = field.get(to.slice(0, 3));
      if (!foe || foe.who !== to || foe.held || foe.behind) continue;
      const hit = from(lines, i + 1, l => /^\|-(?:crit|resisted|supereffective)\|/.test(l) ||
        l.startsWith(`|-enditem|${to}|`) ||
        l.startsWith(`|-activate|${to}|ability: `) && Dex.abilities.get(l.split('|')[3].slice(9)).onDamage);
      const trap = `|-activate|${to}|trapped`;
      // The hit can expose the recipient immediately after the
      // announcement, which still names the disguise.
      const next = lines[hit + 1]?.split('|');
      const revealed = next?.[1] === 'replace' && next[2]?.slice(0, 3) === to.slice(0, 3) && next[3];
      if (lines[hit]?.startsWith(`|-damage|${to}|`) && !lines[hit].includes('|0 fnt') && lines[hit + 1] !== trap &&
          !canTrap(revealed ? { ...foe, types: typesOf(revealed.split(',')[0]) } : foe)) {
        after.set(hit, trap);
        foe.held = true;
      }
    }
    const user = ONLY_TRAPS.exec(line)?.[1], foes = user ? [...field].filter(([at]) => at[1] !== user[1]).map(([, foe]) => foe) : [];
    if (foes.length !== 1 || lines[i + 1] !== `|-fail|${user}`) continue;
    if ((foes[0].held || foes[0].behind) && canTrap(foes[0])) continue;
    out[i] = line.replace('||', () => `|${foes[0].who}|`).slice(0, -'|[still]'.length);
    out[i + 1] = `|-immune|${foes[0].who}`;
  }
  return after.size ? out.flatMap((l, i) => after.has(i) ? [l, after.get(i)] : [l]) : out;
}

// The Magic Coat of Gen 3 and 4 used to go up without a word.
const COATS = /^\|move\|([^|]*)\|Magic Coat(?:\||$)/;
const coated = lines => lines.flatMap((line, i) => {
  const user = COATS.exec(line)?.[1];
  return user && !/^\|-(?:singleturn|fail)\|/.test(lines[i + 1] || '') && !line.includes('|[still]') ? [line, `|-singleturn|${user}|move: Magic Coat`] : [line];
});

// Until 7 November 2024 a Morpeko that Terastallized while it was Hangry was not so any more
// once it was called back. Today it stays that way.
const STAYS_HANGRY = Date.UTC(2024, 10, 7);
function hangry(lines) {
  if (!playedBefore(lines, STAYS_HANGRY)) return lines;
  const now = new Map(), kept = new Set();
  return lines.map((line) => {
    const [, kind, who = '', what = ''] = line.split('|'), name = `${who.slice(0, 2)}${who.slice(3)}`;
    if (kind === '-formechange') now.set(name, what === 'Morpeko-Hangry');
    if (kind === '-terastallize' && now.get(name)) kept.add(name);
    if (!['switch', 'drag'].includes(kind)) return line;
    now.delete(name);
    return kept.has(name) && what.startsWith('Morpeko,') ? line.replace('|Morpeko,', '|Morpeko-Hangry,') : line;
  });
}

// Until 28 January 2025 a Sticky Web still caught one that the rocks or Spikes beside it had
// just knocked out.
const uncaught = lines => lines.filter((line, i) => {
  const [, who] = /^\|-activate\|([^|]*)\|move: Sticky Web$/.exec(line) || [];
  return !who || !/^\|-damage\|[^|]*\|0 fnt\|\[from\] (?:Stealth Rock|Spikes)$/.test(lines[i - 1]) || lines[i - 1].split('|')[2] !== who;
});

// A Court Change with nothing to swap used to say that it swapped before it failed.
const unswapped = lines => lines.filter((line, i) => line !== '|-swapsideconditions' || !lines[i + 1]?.startsWith('|-fail|'));

// Another server showed a move only after the type that Protean gave its user for it.
const TYPED = /^\|-start\|([^|]*)\|typechange\|([^|]*)\|\[from\] ability: (?:Protean|Libero)$/;
function heldStill(lines) {
  const out = lines.slice();
  for (let i = 1; i + 1 < out.length; i++) {
    const [, who, type] = TYPED.exec(out[i]) || [];
    if (!who) continue;
    const [, kind, actor, move, target, from] = inTodaysWords(out[i + 1]).split('|');
    if (actor !== who) continue;
    if (kind === '-anim' && out[i - 1] === `|move|${who}|${move}||[still]`) {
      out[i - 1] = `|move|${who}|${move}|${target}`;
      out.splice(i + 1, 1);
    }
    // Before 35e5fbbd7 the caller changed type. A called move
    // of the same type can still announce that change itself.
    if (kind !== 'move' || !out[i - 1].startsWith(`|move|${who}|`) || !playedBefore(lines, Date.UTC(2024, 5, 22, 3, 15, 38))) continue;
    const caller = out[i - 1].split('|')[3];
    if (from === `[from] move: ${caller}` &&
        Dex.moves.get(caller).callsMove && Dex.moves.get(move).type === type) {
      [out[i], out[i + 1]] = [out[i + 1], out[i]];
    }
  }
  return out;
}

// Another server told of Battle Bond before what it raises, without the line that says an ability did it.
function bonded(lines) {
  return lines.flatMap((line, i) => {
    const [, who] = /^\|-activate\|([^|]*)\|ability: Battle Bond$/.exec(line) || [], boost = at => who && lines[at]?.startsWith(`|-boost|${who}|`);
    if (boost(i + 1)) return [`|-ability|${who}|Battle Bond|boost`];
    const first = /^\|-boost\|/.test(line) && lines.findLastIndex((x, k) => k < i && !x.startsWith('|-boost|')), told = first >= 0 && /^\|-activate\|([^|]*)\|ability: Battle Bond$/.exec(lines[first]);
    return told && line.startsWith(`|-boost|${told[1]}|`) && !lines[i + 1]?.startsWith(`|-boost|${told[1]}|`) ? [line, lines[first]] : [line];
  });
}

// One that was knocked out along with a Neutralizing Gas is told to have a Slow Start as the gas
// ends, since 7 September 2025.
const STIRRED = Date.UTC(2025, 8, 8);
function stirred(lines) {
  if (!playedBefore(lines, STIRRED)) return lines;
  // The old volatile ended silently after a simultaneous faint.
  // Ask the current ability whether it would announce its expiry at
  // that same upkeep, before those faints were processed.
  for (const [i, line] of lines.entries()) {
    const who = /^\|-end\|([^|]+)\|Slow Start\|\[silent\]$/.exec(line)?.[1];
    if (!who || lines[i - 1] !== `|faint|${who}`) continue;
    const began = lines.lastIndexOf(`|-start|${who}|ability: Slow Start`, i);
    const at = lines.lastIndexOf(`|-start|${who}|perish0`, i);
    if (began < 0 || at < began || lines.slice(began, at).some(l => l.includes('Neutralizing Gas') ||
        l.startsWith(`|-end|${who}|Slow Start`) || l.startsWith(`|switch|${who}|`))) continue;
    let end = at + 1;
    while (/^\|-start\|[^|]*\|perish0$/.test(lines[end])) end++;
    if (!lines.slice(end, i).every(l => l === '|upkeep' || l.startsWith('|faint|'))) continue;
    const ability = Dex.abilities.get('Slow Start'), mon = { activeTurns: 0 };
    let said;
    const context = { effectState: {}, add: (kind, _, name) => { said = `|${kind}|${who}|${name}`; } };
    ability.onStart.call(context, mon);
    for (const l of lines.slice(began, at)) {
      if (!l.startsWith('|turn|')) continue;
      said = null;
      mon.activeTurns++;
      ability.onResidual.call(context, mon);
    }
    if (said !== `|-end|${who}|Slow Start`) continue;
    lines = lines.toSpliced(i, 1).toSpliced(end, 0, said);
    // Expiring a volatile skipped the faint queue until after upkeep.
    // The ability callback resolves it immediately, ending some battles.
    if (lines[end + 1] === '|upkeep') {
      let after = end + 2;
      while (lines[after]?.startsWith('|faint|')) after++;
      const won = /^\|(?:win\||tie$)/.test(lines[after] === '|' ? lines[after + 1] : lines[after]);
      if (!won) lines.splice(after, 0, '|upkeep');
      lines.splice(end + 1, 1);
    }
  }
  return lines.flatMap((line, i) => {
    const who = /^\|faint\|(.+)$/.exec(line)?.[1];
    if (!who || lines[i + 1] !== `|-end|${who}|Slow Start|[silent]`) return [line];
    // Before 3d4f34e78 the second faint's silent end told us
    // nothing about the order of its restart and an ally heal.
    if (/^\|-heal\|[^|]+\|[^|]+\|\[from\] ability: [^|]+\|\[of\] [^|]+$/.test(lines[i - 1]) &&
        /^\|-end\|[^|]*\|ability: Neutralizing Gas$/.test(lines[i - 2])) {
      return [`|-start|${who}|ability: Slow Start|[unplaced]`, line];
    }
    // Other abilities can announce their return before this one.
    let at = i - 1;
    while (/^\|-ability\|[^|]+\|[^|]+$/.test(lines[at]) ||
        /^\|-(?:weather|fieldstart)\|[^|]+\|\[from\] ability: /.test(lines[at])) at--;
    return /^\|-end\|[^|]*\|ability: Neutralizing Gas$/.test(lines[at]) ? [`|-start|${who}|ability: Slow Start`, line] : [line];
  });
}

// Before 1 October 2024 (00f3bdc3d), copying the same lasting effect
// again did not restart it. Reuse its announcement only while neither
// participant nor their effects have changed.
function copiedAgain(lines) {
  if (!playedBefore(lines, Date.UTC(2024, 9, 1, 13, 2, 22)) || !lines.some(l => l.startsWith('|-copyboost|'))) return lines;
  let copy;
  return lines.flatMap((line, i) => {
    if (/^\|(?:switch|drag|replace|swap|faint|-transform|-start|-end|-clearallboost)\|/.test(line)) copy = null;
    if (!line.startsWith('|-copyboost|')) return [line];
    const prior = lines[i - 1];
    if (line === copy?.line && prior === copy.move) return [copy.start, line];
    const [, , who, , from = ''] = line.split('|'), effect = prior?.split('|')[3], move = lines[i - 2];
    copy = null;
    if (move?.startsWith(`|move|${who}|`) && from === `[from] move: ${move.split('|')[3]}` &&
        effect?.startsWith('move: ') && prior === `|-start|${who}|${effect}|[silent]` &&
        !Dex.moves.get(effect.slice(6)).condition?.duration) copy = { line, move, start: prior };
    return [line];
  });
}

// Someone else can take over for a player, or a player go by another name, and the lines
// after it name that one. The side stays under its first name here.
function tookOver(lines) {
  const first = new Map(), now = new Map();
  return lines.map((line) => {
    const [, kind, side, name] = line.split('|');
    if (kind === 'player' && name) { if (!first.has(side)) first.set(side, name); now.set(side, name); }
    if (kind === 'win') {
      // A reconnect can change only the spelling of an account.
      // Prefer the exact name and accept only an unambiguous ID.
      const id = toID(side), players = [...now];
      const exact = players.filter(([, called]) => called === side);
      const winner = exact.length || !id ? exact : players.filter(([, called]) => toID(called) === id);
      return winner.length === 1 ? `|win|${first.get(winner[0][0])}` : line;
    }
    const of = /^\|-side(?:start|end)\|(p[1-4]): ([^|]*)/.exec(line);
    if (!of || !now.has(of[1])) return line;
    const id = toID(of[2]);
    if (of[2] !== now.get(of[1]) && (!id || id !== toID(now.get(of[1])))) return line;
    return line.replace(`${of[1]}: ${of[2]}`, () => `${of[1]}: ${first.get(of[1])}`);
  });
}

// How many had fallen for a Supreme Overlord was told from the middle of December 2022 on.
function counted(lines) {
  return lines.flatMap((line, i) => {
    // Before 0acd8f758 even the first lead revealed its ability.
    // Keep that for the set reader when today's simulator is silent.
    const early = /^\|-ability\|((p[1-4])[a-d]: [^|]*)\|Supreme Overlord$/.exec(line);
    if (early && playedBefore(lines, Date.UTC(2022, 11, 10))) {
      if (!lines.slice(0, i).some(l => l.startsWith(`|faint|${early[2]}`))) return [line + '|[silent]'];
      line = `|-activate|${early[1]}|ability: Supreme Overlord`;
    }
    const [, holder, side] = /^\|-activate\|((p[1-4])[a-d]: [^|]*)\|ability: Supreme Overlord$/.exec(line) || [];
    if (!holder || lines[i + 1]?.startsWith(`|-start|${holder}|fallen`)) return [line];
    const fallen = Math.min(5, lines.slice(0, i).filter(line => line.startsWith(`|faint|${side}`)).length);
    return fallen ? [line, `|-start|${holder}|fallen${fallen}|[silent]`] : [line];
  });
}

// Some servers show an Air Balloon before the entry hazard (with
// its setter named) and before the count of fallen teammates.
function balloonOnEntry(lines) {
  const out = lines.slice();
  for (let i = 0; i < out.length; i++) {
    const holder = /^\|-item\|([^|]*)\|Air Balloon$/.exec(out[i])?.[1];
    if (!holder) continue;
    const [, hit, cause] = /^\|-damage\|([^|]+)\|[^|]+\|\[from\] ([^|]+)\|\[of\] /.exec(out[i + 1]) || [];
    if (hit === holder && out[i - 1]?.startsWith(`|switch|${holder}|`) && Dex.conditions.get(cause).onSwitchIn) {
      [out[i], out[i + 1]] = [out[i + 1], out[i]];
      i++;
    }
    if (out[i + 1] === `|-activate|${holder}|ability: Supreme Overlord` && out[i + 2]?.startsWith(`|-start|${holder}|fallen`)) out.splice(i, 0, ...out.splice(i + 1, 2));
  }
  return out;
}

// An Ally Switch without an ally says which move failed since 20 February 2024.
const NAMES_ITSELF = Date.UTC(2024, 1, 20);
function switchedAlone(lines) {
  if (!playedBefore(lines, NAMES_ITSELF)) return lines;
  const singles = lines.includes('|gametype|singles'), fallen = new Set();
  return lines.map((line, i) => {
    const [, kind, who = ''] = line.split('|'), slot = who.slice(0, 3);
    if (kind === 'faint') fallen.add(slot);
    if (kind === 'switch' || kind === 'drag') fallen.delete(slot);
    const ally = slot.slice(0, 2) + (slot[2] === 'a' ? 'b' : 'a');
    if ((!singles && !fallen.has(ally)) || line !== `|-fail|${who}`) return line;
    // A caller can be named between the empty target and [still].
    const move = lines[i - 1];
    return move?.startsWith(`|move|${who}|Ally Switch||`) && move.endsWith('|[still]') ? `${line}|move: Ally Switch` : line;
  });
}

// Until 18 October 2026 one that knocked itself out going after another that left (by its confusion,
// by what it touched) fainted once the one in its place had come in.
function chasedOut(lines) {
  if (!playedBefore(lines, FAINT_FIRST)) return lines;
  const out = lines.slice();
  for (let i = 1; i < out.length; i++) {
    const [, kind, who = ''] = out[i].split('|'), fell = /^\|faint\|(.*)$/.exec(out[i + 1] || '')?.[1];
    if (kind !== 'switch' || !fell || fell.slice(0, 2) === who.slice(0, 2)) continue;
    const began = out.findLastIndex((line, k) => k < i && /^\|(?:-activate\|[^|]*\|move: Pursuit$|turn\||switch\|)/.test(line));
    if (out[began]?.startsWith(`|-activate|${who.slice(0, 3)}`) && out.slice(began, i).some(line => line.startsWith(`|-damage|${fell}|0 fnt`))) out.splice(i, 2, out[i + 1], out[i]);
  }
  return out;
}

// Who threw a Berry that heals whomever it hits is told since 7 September 2025.
const THROWN = Date.UTC(2025, 8, 8);
function thrown(lines) {
  if (!playedBefore(lines, THROWN)) return lines;
  return lines.map((line, i) => {
    const [, eater, item, ability] = /^\|-heal\|([^|]*)\|[^|]*\|\[from\] (?:item: ([^|]* Berry)|ability: ([^|]+))$/.exec(line) || [];
    if (!eater) return line;
    // The item may have announced its own effect immediately before
    // an ability healed the recipient of the same Berry.
    const prior = lines[i - 1];
    // Since 3d4f34e78 EatItem receives the source of the hit too.
    // A resist Berry brackets the ability's heal between two reports.
    const eats = ability && Dex.abilities.get(ability).onEatItem;
    if (eats && prior?.startsWith(`|-enditem|${eater}|`) &&
        prior.endsWith('|[eat]') && lines[i + 1] === prior.replace('|[eat]', '|[weaken]')) {
      let j = i - 2;
      while (/^\|-(?:supereffective|resisted|crit|immune|miss)\|/.test(lines[j])) j--;
      // A spread move names just one of the slots it hit.
      const [, kind, source, , target, ...tags] = lines[j]?.split('|') || [];
      const spread = tags.find(tag => tag.startsWith('[spread] '))?.slice(9).split(',');
      if (kind === 'move' && source !== eater && (target === eater || spread?.includes(eater.slice(0, 3)))) {
        return `${line}|[of] ${source}`;
      }
    }
    const berry = item || eats && prior?.split('|')[2] === eater &&
      /\|\[from\] item: ([^|]* Berry)(?:\||$)/.exec(prior)?.[1];
    if (!berry) return line;
    // The target's own item can activate between the heal and the
    // thrower's loss. Stay within the same action and match the Berry.
    const end = from(lines, i + 1, l => !NEXT_ACTION.test(l));
    const thrower = lines.slice(i + 1, end).find(l => l.startsWith('|-enditem|') &&
      l.endsWith(`|${berry}|[from] move: Fling`))?.split('|')[2];
    return thrower && thrower !== eater ? `${line}|[of] ${thrower}` : line;
  });
}

// Before 924917ba7 a gender immunity printed as a failed move.
// In singles the active foe restores the missing target. Ask the
// simulator about the two genders the entrances actually disclosed.
function genderImmunity(lines) {
  if (!lines.includes('|gametype|singles') || !playedBefore(lines, Date.UTC(2023, 0, 16, 2, 16, 34))) return lines;
  const active = new Map(), out = lines.slice();
  for (const [i, line] of lines.entries()) {
    const [, kind, who, name, target] = line.split('|');
    if (kind === 'poke' && name && Object.values(Dex.species.get(name.split(',')[0]).abilities).includes('Illusion')) return lines;
    if (kind === 'switch' || kind === 'drag' || kind === 'replace') {
      const [species, ...details] = name.split(', ');
      const gender = details.find(s => s === 'M' || s === 'F') || Dex.species.get(species).gender;
      active.set(who[1], { who, gender });
    } else if (kind === 'faint') active.delete(who[1]);
    if (kind !== 'move' || target || !line.endsWith('|[still]') || lines[i + 1] !== `|-fail|${who}`) continue;
    const test = Dex.moves.get(name).onTryImmunity;
    if (!/\.gender\b/.test(String(test))) continue;
    const user = active.get(who[1]), foe = active.get(who[1] === '1' ? '2' : '1');
    if (user?.who !== who || !user.gender || !foe?.gender || test(foe, user) !== false) continue;
    out[i] = line.replace('||', () => `|${foe.who}|`).slice(0, -'|[still]'.length);
    out[i + 1] = `|-immune|${foe.who}`;
  }
  return out;
}

// A replacement request can publish a move before a delayed miss
// annotates it. In Gen 3 the search also follows the annotation
// across a turn boundary when no newer move was made.
function missedAfterSwitch(lines) {
  const priorTurn = lines.includes('|gen|3');
  let out = lines;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].startsWith('|-miss|')) continue;
    const target = delayedTarget(lines[i - 1], priorTurn ? Dex.forGen(3) : Dex);
    if (!target || lines[i].split('|')[3] !== target) continue;
    const last = lines.findLastIndex((line, j) => j < i && /^\|(?:move|-anim)\|/.test(line));
    if (last < 0 || out[last].includes('|[miss]')) continue;
    const between = lines.slice(last + 1, i);
    if (between.some(l => l.startsWith('|turn|')) ? !priorTurn : !between.some(l => l.startsWith('|switch|'))) continue;
    if (out === lines) out = lines.slice();
    out[last] += '|[miss]';
  }
  return out;
}

// Until d7832d973 (14 March 2024) the check for a queued move
// came after an immunity or a terrain block. Ask today's callback
// only when we can see the target's choice or know it already acted.
const ASKED_LATE = Date.UTC(2024, 2, 15);
function askedFirst(lines) {
  if (!playedBefore(lines, ASKED_LATE)) return lines;
  const acted = new Set(), out = lines.slice();
  for (const [i, line] of lines.entries()) {
    const [, kind, who, what, target] = line.split('|');
    if (kind === 'turn') acted.clear();
    if (kind === 'move' || kind === 'switch' || kind === 'drag') acted.add(who);
    if (kind !== 'move' || what !== 'Upper Hand' || !target) continue;
    const block = lines[i + 1], field = `|-activate|${target}|move: `;
    if (block !== `|-immune|${target}` && !(block?.startsWith(field) && Dex.moves.get(block.slice(field.length)).terrain)) continue;
    if (!acted.has(target)) {
      const later = lines.slice(i + 2).find(l => /^\|(?:turn|upkeep|swap|switch|drag)(?:\||$)/.test(l) ||
        l.startsWith(`|move|${target}|`) || l.startsWith(`|-start|${target}|`));
      if (!later?.startsWith(`|move|${target}|`) || later.includes('[from]')) continue;
      const move = Dex.moves.get(later.split('|')[3]);
      const queue = { willMove: () => ({ choice: 'move', move }) };
      if (!move.exists || Dex.moves.get(what).onTry.call({ queue }, {}, {}) !== false) continue;
    }
    out[i] = `|move|${who}|${what}||[still]`;
    out[i + 1] = `|-fail|${who}`;
  }
  return out;
}

// ROM printed a status Z-Move's boosts ahead of the move and tagged
// both. Keep all the boosts, in order, just after the move as on Showdown.
function powered(lines) {
  if (!lines.some(l => l.startsWith('|-zpower|'))) return lines;
  const out = lines.slice();
  for (const [i, line] of lines.entries()) {
    if (!line.startsWith('|-zpower|')) continue;
    const user = line.split('|')[2];
    const at = from(lines, i + 1, l => l.startsWith(`|-boost|${user}|`) && l.endsWith('|[zeffect]'));
    if (at === i + 1 || !lines[at]?.startsWith(`|move|${user}|Z-`) || !/\|\[anim\][^|]+\|\[zeffect\]$/.test(lines[at])) continue;
    out.splice(at, 1);
    out.splice(i + 1, 0, lines[at].replace(/\|\[zeffect\]$/, ''));
  }
  return out;
}

/** The log of a replay in the lines of today. */
export function inTodaysLines(lines) {
  lines = lines.filter(line => !roomActivity(line));
  return [tookOver, copiedAgain, trimmed, chasedOut, scattered, namedPlayers, named, bred, leftOpen, crowned, returned, spokenFirst, hazardFirst, tidied, takenWhole, masked, ended, caught, genderImmunity, prepared, powered, hosted, stirred, waited, afterSuppression, simultaneousBoost, balloonFirst, counted, balloonOnEntry, switchedAlone, askedFirst, thrown, announced, replaced, paidLast, relieved, allOut, coloured, blocked, blockedDrain, refusedHeal, full, syrupOnce, fallen, missedAfterSwitch, gen3, takesFirst, bothProtected, givenFirst, bitten, unheld, hangry, coated, unswapped, uncaught, bonded, heldStill, shone, commanded, shed, danced, rushed, freed].reduce((log, rule) => rule(log), lines).map(inTodaysWords);
}
