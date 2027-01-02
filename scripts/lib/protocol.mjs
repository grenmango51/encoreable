/**
 * Protocol log helpers.
 *
 * Room logs carry chat, joins, wall-clock timestamps and html that a bare
 * simulator log never emits, and `|t:|` ticks differ between two replays of the
 * same battle purely because they ran at different seconds. Strip all of it
 * before comparing two logs.
 */

const TIMESTAMP = 't:';

// A queued move may announce itself before its user ever acts. Other
// callbacks execute the queued move during a switch, with the move itself
// as its [from] tag. The second kind orders guesses and proves no move slot:
// Showdown must still offer the choice and reproduce the log.
export function announcedMove(dex, parts, from) {
  // A preparation can be followed by a refusal that omits the
  // move. Keep the announcement as a guess even in that case.
  const name = parts[1] === '-prepare' && parts.includes('[premajor]') ? parts[3] :
    parts[1] === '-singleturn' && parts[3]?.startsWith('move: ') && parts[3].slice(6);
  if (name) {
    const move = dex.moves.get(name);
    if (move.beforeTurnCallback || move.priorityChargeCallback) return move;
  }
  if (parts[1] === 'move' && from) {
    const move = dex.moves.get(parts[3]);
    if (move.beforeTurnCallback && dex.moves.get(from.replace(/^move: /, '')).id === move.id) return move;
  }
}

const ROOM_ONLY = new Set([
  '', 'init', 'title', 'users', 'j', 'J', 'join', 'l', 'L', 'leave', 'c', 'c:', 'chat',
  ':', TIMESTAMP, 'uhtml', 'uhtmlchange', 'html', 'raw', 'expire', 'askreg', 'inactive',
  'inactiveoff', 'n', 'N', 'name', 'unlink', 'notify', 'seed', 'message', 'error',
  'debug', 'bigerror', 'chatmsg', 'chatmsg-raw', 'controlshtml', 'fieldhtml',
  'battle', 'b', 'tournament', 'pm', 'popup', 'badge',
  // `request` rides the channel-1 stream, which the omniscient log never carried.
  // `tempnotify` and `tempnotifyoff` are how a Bo3 room asks for the next game -
  // room furniture that arrives after `|win|` and that no simulator emits.
  'request', 'sentchoice', 'cantleave', 'allowleave', 'tempnotify', 'tempnotifyoff',
  // A moderator hid a player's chat, which can also come after the `|win|`.
  'hidelines',
]);

/**
 * Messages the retired `>eval` RNG controller wrote into the battle itself.
 * Recordings made with it still carry them; no simulator emits them.
 */
const RNG_MESSAGE = /^\|-message\|#rng /;

/**
 * How the room announces a player who stopped playing (`server/room-battle.ts`,
 * `forfeitPlayer`, and `/forfeit` in `server/chat-commands/core.ts`): since
 * upstream's late-2026 wording, `forfeited the series` in a best-of and `was made
 * to forfeit` for a forfeit the player did not type. The simulator only sees the
 * `>forcelose` that follows, and prints the `|win|`. Bans and tournament
 * disqualifications pass their reasons from room-game.ts and tournaments/index.ts.
 */
const FORFEIT_MESSAGE = /^\|-message\|(?:All players are inactive|.+ (?:forfeited|forfeited the series|was made to forfeit|lost due to inactivity|lost by being offline too long|forfeited by changing their name|lost by having an inappropriate name|lost by being banned|was disqualified from the tournament))\.$/;

/**
 * Wording that differs between simulator versions for the same event. Upstream
 * names the stat an ability kept from dropping by id (`atk`); 0.11.11, which
 * recorded every battle in `recordings/local/` until the pin moved to an upstream
 * commit, named it (`Attack`). A comparison can mix the
 * two, so both sides are brought to the id.
 */
const UNBOOST_BY_NAME = /^(\|-fail\|[^|]*\|unboost\|)(Attack|Defense)(\||$)/;
const STAT_ID = { Attack: 'atk', Defense: 'def' };
// Silent lines that tell nothing the log had not shown, and that only some versions
// print: the end of an ability's effect for a Pokemon called back (Slow Start's and
// Supreme Overlord's until 2026, Flash Fire's in the Champions formats until that
// winter), and the forme a Pokemon that fainted goes back to (since the summer of 2025).
// Some versions of Gen 3 also printed Pressure to everyone, and a hint with each Knock Off,
// and battles of 500 turns had another one about a tie. The Illusion Level Mod
// hint repeats its rule after a reveal. The old display bug had no such hint.
// Since 651b6fa85 a failed retry repeats the earlier warning that
// the effect will never resolve. Keep both that warning and the failure.
const UNTOLD = /^\|(?:-end\|[^|]*\|(?:fallen\w*|ability: Flash Fire|Slow Start)|detailschange\|p[1-4]: [^|]*\|[^|]*|-ability\|[^|]*\|(?:Pressure|Supreme Overlord))\|\[silent\]$|^\|-hint\|(?:In Gens 3-4, Knock Off only makes|If you want to tie earlier,|Illusion Level Mod is active,) |^\|-hint\|A previous (?:Wish|future attack) is stuck on this slot and will never resolve\.$/;

// Some older public logs contain a private ability announcement.
// Its absence tells nothing, but a printed one must have happened.
export function* publishedAbilities(log) {
  let turn = 0;
  for (const line of Array.isArray(log) ? log : log.split('\n')) {
    if (line.startsWith('|turn|')) turn = Number(line.slice(6));
    if (line.startsWith('|-ability|') && line.endsWith('|Pressure|[silent]')) yield { turn, line };
  }
}

// The same event in the words of 2023 to early 2026, and in today's.
const OLD_WORDING = [
  [/\|\[from\](?=\w)/, '|[from] '],
  [/^(\|-weather\|)Snow(?=\||$)/, '$1Snowscape'],
  [/^(\|-weather\|[A-Z][a-z]+) (?=[A-Z][a-z]+(?:\||$))/, '$1'],
  [/^(\|-activate\|[^|]*\|)(?:move: )?Skill Swap\|([^|]+)\|\[ability\] ([^|]*)\|\[ability2\] ([^|]*)$/, '$1Skill Swap|$3|$4|[of] $2'],
  [/^(\|-activate\|[^|]*\|)move: (?=Skill Swap\|)/, '$1'],
  [/^(\|-ability\|[^|]*\|[^|]*\|)(?=\[from\] ability: (Trace|Receiver|Power of Alchemy)\|)/, '$1$2|'],
  [/^(\|-activate\|[^|]*\|ability: (?:Mummy|Lingering Aroma)\|)([^|]*)\|\[of\] ([^|]*)$/, '$1$3|[ability] $2'],
  [/^\|-activate\|([^|]*)\|ability: Wandering Spirit\|([^|]*)\|Wandering Spirit\|\[of\] ([^|]*)$/, '|-activate|$3|Skill Swap|Wandering Spirit|$2|[of] $1'],
  [/^(\|-hint\|If a )Flying (Terastallized Pok[eé]mon uses Roost, it remains Flying-type\.)$/, '$1$2'],
  [/^(\|-hint\|Psychic Terrain doesn't affect )Pokémon immune to Ground\.$/, '$1airborne Pokémon.'],
  [/^(\|-ability\|[^|]*\|Supersweet Syrup)\|boost$/, '$1'],
  [/^(\|-item\|.*\|\[from\] ability: Frisk\|.*)\|\[identify\]$/, '$1'],
  [/^(\|-damage\|.*\|\[from\] Recoil)\|\[of\] [^|]*$/, '$1'],
  [/^(\|-damage\|[^|]*\|[^|]*\|\[from\] (?:psn|brn|Curse|Salt Cure|Spikes|Stealth Rock|Sandstorm|Hail))\|\[of\] [^|]*$/, '$1'],
  [/^(\|-start\|[^|]*\|)move: Salt Cure\|\[of\] [^|]*$/, '$1Salt Cure'],
  [/^(\|-end\|[^|]*\|)move: (?=Disable$)/, '$1'],
  [/^(\|-start\|[^|]*\|)move: (?=Mud Sport$)/, '$1'],
  [/^\|-curestatus\|[^|]*\|[^|]*\|\[from\] ability: Natural Cure$/, '$&|[silent]'],
  [/\|\[from\] move: (?=Pursuit$)/, '|[from] '],
  [/^(\|move\|.*\|\[from\] )(?=(?:Assist|Copycat|Instruct|Metronome|Mirror Move|Nature Power|Sleep Talk)(?:\||$))/, '$1move: '],
  [/^(\|-side(?:start|end)\|[^|]*\|)(?=Light Screen$)/, '$1move: '],
  [/^(\|poke\|[^|]*\|[^|]*\|)item$/, '$1'],
];
// A format's rules and hints, which upstream spelled "Pokémon" until October 2026 and
// mostly "Pokemon" since: both sides are brought to the plain spelling.
const RULE_ACCENT = /^\|rule\|/;

/** A line of a battle in the words of today. Rebuilds print the same lines over and over. */
const said = new Map();
export function inTodaysWords(line) {
  let now = said.get(line);
  if (now !== undefined) return now;
  now = line;
  for (const [old, today] of OLD_WORDING) now = now.replace(old, today);
  now = now.replace(UNBOOST_BY_NAME, (all, head, name, tail) => `${head}${STAT_ID[name]}${tail}`);
  if (said.size > 2e4) said.clear();
  said.set(line, now);
  return now;
}

/** Mask the simulator's wall-clock ticks when a comparison needs raw log offsets. */
export function maskTimestamps(lines) {
  const prefix = `|${TIMESTAMP}|`;
  return lines.map(line => line.startsWith(prefix) ? prefix : line);
}

// Showdown used to print the team sizes above the game type and generation, or
// above the team preview. Today they stand right before the start and count those that
// were picked, so an older log is read that way.
function headed(lines) {
  const first = lines.findIndex(line => line.startsWith('|teamsize|'));
  if (first < 0) return lines;
  const start = lines.indexOf('|start', first);
  const sizes = lines.slice(first, start).filter(line => line.startsWith('|teamsize|'));
  const from = start - sizes.length, picked = Number(/^\|teampreview\|(\d+)/.exec(lines.find(line => line.startsWith('|teampreview|')))?.[1] || Infinity);
  if (start < 0 || lines.slice(from, start).every(line => line.startsWith('|teamsize|'))) return lines;
  const rest = lines.slice(0, start).filter(line => !line.startsWith('|teamsize|'));
  return [...rest, ...sizes.map(line => line.replace(/\d+$/, size => Math.min(size, picked))), ...lines.slice(start)];
}

// A dance that Dancer copied fails without a word of where it came from for a Pokemon
// locked into another move, and so does one that something else keeps it from (Taunt).
// What its confusion does comes between the two.
const COPIES = /^\|-activate\|([^|]*)\|ability: Dancer$/;
export function dancedAlong(lines, i) {
  const line = lines[i], who = /^\|(?:move|cant)\|([^|]*)\|/.exec(line)?.[1];
  if (!who || !(line.startsWith('|move|') ? line.endsWith('||[still]') : !line.endsWith('|[from] ability: Dancer'))) return line;
  let at = i - 1;
  while ([`|-activate|${who}|confusion`, `|-end|${who}|confusion`].includes(lines[at])) at--;
  return COPIES.exec(lines[at])?.[1] === who ? `${line}|[from] ability: Dancer` : line;
}

/**
 * The battle-mechanics lines of a log. The room also emits player metadata on
 * joins and leaves. Score fingerprints retain those lines for compatibility, and
 * those of `UNTOLD`; the oracle uses them to place recorded player updates.
 */
export function battleLines(log, { keepPlayerMetadata = false } = {}) {
  const lines = Array.isArray(log) ? log : String(log).split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.charCodeAt(0) !== 124) continue; // '|'
    const sep = line.indexOf('|', 1);
    const kind = sep < 0 ? line.slice(1) : line.slice(1, sep);
    if (kind === 'player') {
      if (!keepPlayerMetadata) continue;
    } else if (ROOM_ONLY.has(kind)) {
      continue;
    }
    // Two protections of one stat drop (bothProtected). The old
    // ability stays in the source, only the item speaks today.
    if (kind === '-fail' && lines[i + 1]?.includes('|[from] item: Clear Amulet|')) {
      const who = /^\|-fail\|([^|]+)\|unboost\|atk\|\[from\] ability: [^|]+\|\[of\] \1$/.exec(line)?.[1];
      if (who && lines[i + 1] === `|-fail|${who}|unboost|[from] item: Clear Amulet|[of] ${who}`) continue;
    }
    // Older switches could announce a cure after lethal damage. Keep the
    // ability in the source for set reading, skip the cure in the comparison.
    if (!keepPlayerMetadata && kind === '-curestatus') {
      const sep2 = line.indexOf('|', sep + 1);
      const who = sep2 < 0 ? line.slice(sep + 1) : line.slice(sep + 1, sep2);
      if (lines[i - 1] === `|-damage|${who}|0 fnt` && lines[i + 1] === `|faint|${who}` &&
          lines[i + 2]?.startsWith('|-hint|Previously chosen switches continue') && line.includes('|[from] ability: ')) continue;
    }
    if (RNG_MESSAGE.test(line) || FORFEIT_MESSAGE.test(line) || (!keepPlayerMetadata && UNTOLD.test(line))) continue;
    kept.push(line);
  }
  const all = headed(kept);
  const out = new Array(all.length);
  for (let i = 0; i < all.length; i++) {
    let line = all[i];
    if (line.startsWith('|player|')) { out[i] = line.split('|').slice(0, 5).join('|'); continue; }
    if (line.startsWith('|rule|')) { out[i] = line.replace(/é/g, 'e'); continue; }
    if (line.startsWith('|move|') || line.startsWith('|cant|')) line = dancedAlong(all, i);
    line = inTodaysWords(line);
    out[i] = !keepPlayerMetadata && line.startsWith('|-hint|') ? line.replace(/é/g, 'e') : line;
  }
  return out;
}

/** Every order of `items`, the given one first. */
export function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([items[i], ...rest]);
  }
  return out;
}

/**
 * Whether a party that started in this order prints the cures of a whole team (Heal
 * Bell) as the log shows them: in the order of the party, which every switch since
 * has changed. Only such a cure names a Pokemon in the back.
 */
export function curedInOrder(names, lines, side) {
  const party = names.slice();
  let run = [];
  const ascends = () => {
    const at = run.map(([, name]) => party.indexOf(name));
    const back = run.some(([slot]) => !slot);
    run = [];
    return !back || at.every((n, i) => !i || n > at[i - 1]);
  };
  for (const line of lines) {
    const [, kind, who, to] = line.split('|');
    const [, of, slot, name] = /^(p[1-4])([a-d]?): (.+)$/.exec(who) || [];
    if (kind === '-curestatus' && of === side) { run.push([slot, name]); continue; }
    if (run.length && kind !== '-immune' && !ascends()) return false;
    const now = of === side && slot ? 'abcd'.indexOf(slot) : -1;
    const from = now < 0 ? -1 : kind === 'swap' ? Number(to) : kind === 'switch' || kind === 'drag' ? party.indexOf(name) : -1;
    if (from >= 0) [party[now], party[from]] = [party[from], party[now]];
  }
  return ascends();
}

export const HANDED_ON = /^\|-activate\|[^|]*\|ability: Symbiosis\|[^|]*\|\[of\] (.*)$/;

/**
 * The knockout a Focus Sash, a Sturdy or an Endure turned into 1 HP, where the
 * log shows what held the Pokemon. An ally can replace a consumed
 * item before the HP line, naming its recipient.
 */
export function heldHit(lines, index) {
  const [, kind, who, , tag] = String(lines[index]).split('|');
  if (!['-enditem', '-activate', '-ability'].includes(kind) || tag) return;
  let at = index + 1;
  if (kind === '-enditem' && HANDED_ON.exec(lines[at])?.[1] === who) at++;
  if (lines[at]?.startsWith('|split|')) at++;
  const [, next, taker, hp, from] = String(lines[at]).split('|');
  if (next === '-damage' && taker === who && /^1\//.test(hp) && !from) return `|-damage|${who}|0 fnt`;
}

// Number of announcements before the damage line (or its raw split).
export function heldBefore(lines, index) {
  const count = HANDED_ON.test(lines[index - 1]) ? 2 : 1;
  if (heldHit(lines, index - count)) return count;
}

// The colour on a public percentage is evidence for replaying HP.
// Only the numeric estimate used to order guesses can ignore it.
export function hpNumbers(token) {
  return token.split(' ')[0].replace(/(\/100)[gyr]$/, '$1').split('/').map(Number);
}

/**
 * How far the hits of a side's Beat Ups are from what a party that started in this
 * order deals: one by each member that has not fainted and has no status, in the order
 * they stand in, each as strong as `strengths` says. Rolls spread by 5%, and a whole
 * percentage leaves a small hit much less exact.
 */
export function beatUpOff(names, strengths, lines, side, scale = () => 1, screen = () => 1) {
  const changes = new Map();
  let ours = new Set(), theirs = new Set();
  const strong = new Map(names.map((name, i) => [name, strengths[i]])), party = names.slice(), unfit = new Set(), left = new Map();
  const critical = Number(lines.find(line => line.startsWith('|gen|'))?.slice(5)) < 6 ? 2 : 1.5;
  let use = null, off = 0;
  const weigh = () => {
    const hits = use?.hits || [];
    use = null;
    const offOf = hits => {
      const sum = by => hits.reduce((total, hit) => total + by(hit), 0), scale = sum(x => x.lost * x.by) / sum(x => x.by ** 2);
      return hits.length > 1 ? sum(x => (x.lost - scale * x.by) ** 2 / ((0.05 * scale * x.by) ** 2 + x.exact ** 2)) : 0;
    };
    // The one that met full HP can have been weakened alone (Multiscale).
    // Still prefer the closer fit when only the later hits agree.
    const all = offOf(hits);
    off += hits[0]?.full ? Math.min(all, 4 + offOf(hits.slice(1)) + all / (1 + all)) : all;
  };
  for (const [i, line] of lines.entries()) {
    const [, kind, who, what, hp] = line.split('|');
    const [, of, slot, name] = /^(p[1-4])([a-d]?): (.+)$/.exec(who) || [];
    if (use && /^(?:move|switch|drag|turn|upkeep|win)$/.test(kind)) weigh();
    if (kind === '-clearallboost') changes.clear();
    if (kind === '-swapsideconditions') [ours, theirs] = [theirs, ours];
    if (!of) continue;
    if (kind === '-sidestart') (of === side ? ours : theirs).add(what);
    if (kind === '-sideend') (of === side ? ours : theirs).delete(what);
    const enters = kind === 'switch' || kind === 'drag', now = of === side && slot ? 'abcd'.indexOf(slot) : -1;
    if (enters || kind === '-clearboost') changes.delete(who);
    if ((what === 'atk' || what === 'def') && ['-setboost', '-boost', '-unboost'].includes(kind)) {
      if (!changes.has(who)) changes.set(who, { atk: 0, def: 0 });
      const stats = changes.get(who);
      if (kind === '-setboost') stats[what] = Number(hp);
      else stats[what] += kind === '-boost' ? Number(hp) : -Number(hp);
    }
    if (kind === 'move' && of === side && what === 'Beat Up') {
      use = { source: who, target: hp, hits: [], times: 1, able: party.filter(one => one === name || !unfit.has(one)) };
    } else if (use && kind === '-crit' && who === use.target) {
      use.times = critical;
      for (const effect of theirs) use.times *= screen(effect);
    } else if (use && who === use.target && /Substitute$/.test(what) && (kind === '-end' || kind === '-activate' && hp === '[damage]')) {
      // A hit hidden behind the substitute still spends a party member.
      use.able.shift();
      use.times = 1;
    } else if (enters || kind === '-damage' || kind === '-heal' || kind === '-sethp') {
      const token = enters ? hp : what, [has, max] = hpNumbers(token), share = max ? 100 * has / max : 0;
      // A knockout, even one cut to leave 1 HP, only bounds the hit from below.
      if (use && who === use.target && kind === '-damage' && !line.includes('|[from]')) {
        const strength = strong.get(use.able.shift());
        if (has && strength && !heldBefore(lines, i)) {
          const relative = (mon, stat) => scale(mon, stat, changes.get(mon)?.[stat], use.times !== 1);
          const by = use.times * strength * relative(use.source, 'atk') / relative(who, 'def');
          use.hits.push({ lost: left.get(who) - share, by, exact: max === 100 ? 0.4 : 40 / max, full: left.get(who) === 100 });
        }
        use.times = 1;
      }
      left.set(who, share);
      if (of === side) unfit[/ (?!fnt)|^0/.test(token) ? 'add' : 'delete'](name);
    } else if (of === side && (kind === '-status' || kind === 'faint')) unfit.add(name);
    else if (of === side && kind === '-curestatus') unfit.delete(name);
    const from = now < 0 ? -1 : kind === 'swap' ? Number(what) : enters ? party.indexOf(name) : -1;
    if (from >= 0) [party[now], party[from]] = [party[from], party[now]];
  }
  weigh();
  return off;
}

/**
 * Check where each side submitted a choice before comparing simulator-serialized
 * choices. Keep every other input command intact, including seeds and RNG rules.
 */
export function inputLogChoiceShape(log) {
  return log.trim().split('\n').map(line => line.replace(/^(>p[1-4] )\S.*$/, '$1'));
}

/**
 * A log with every Illusion seen through. A Pokemon with Illusion is sent in
 * shown as someone else - that one's name and details - until a hit breaks it
 * and `|replace|` shows who it really was. Every line from its switch-in to the
 * `|replace|` names it by the real name here. `disguises` lists, per side, the
 * names it was shown as. Lines are compared as shown: the simulator prints the
 * same disguise. What was really sent in, and who really acted, is read here.
 *
 * With the team sheets (`sheets`, per side: `members` with each Pokemon's
 * `name`, `moves` as ids, `maxhp` and whether it has `illusion`, and whether
 * the log shows that side's HP `exact`), a disguise no hit broke is seen
 * through too, from its switch-in to its next one: when the Pokemon shown uses
 * a move its sheet does not have and the Illusion user's does, or shows an
 * exact max HP the Illusion user can have and no spread of its own gives
 * (`hpSpan`, every max HP its Stat Points allow, when the sheet has it). `forced` names switch-ins, by
 * line index, to read as the Illusion user without that proof - a guess the
 * rebuild tests by whether the battle then plays out as the log shows.
 */
export function unmaskIllusion(lines, sheets = null, forced = null) {
  const out = lines.slice();
  const shownAt = new Map();
  const disguises = { p1: [], p2: [] };
  for (let i = 0; i < out.length; i++) {
    const parts = String(out[i]).split('|');
    const m = /^(p[1-4][a-d]): (.+)$/.exec(parts[2] || '');
    if (!m) continue;
    const [, slot, name] = m;
    if (parts[1] === 'switch' || parts[1] === 'drag') { shownAt.set(slot, { at: i, name }); continue; }
    if (parts[1] === 'swap') swapStays(shownAt, slot, parts[3], i);
    if (parts[1] !== 'replace') continue;
    const shown = shownAt.get(slot);
    shownAt.delete(slot);
    if (!shown || shown.name === name) continue;
    const listed = disguises[slot.slice(0, 2)];
    if (listed && !listed.includes(shown.name)) listed.push(shown.name);
    rename(out, shown, slot, name, i);
    const head = String(out[shown.at]).split('|');
    head[3] = parts[3];
    out[shown.at] = head.join('|');
  }
  if (sheets) for (const side of ['p1', 'p2']) unmaskBySheet(out, side, sheets[side], disguises, forced);
  if ((disguises.p1.length || disguises.p2.length) && lines.some(line => /^\|-curestatus\|p[12]: /.test(line))) unmaskBench(out, lines);
  return { lines: out, disguises };
}

/**
 * Until December 2026 Showdown named one on the bench as its Illusion had last shown it
 * (`benchednamemod`). Where a cure of the whole team names one that had nothing to be
 * cured of, it was the one last shown as that.
 */
function unmaskBench(out, lines) {
  const shown = new Map(), ill = new Map();
  for (const [i, line] of out.entries()) {
    const [, kind, who, what, hp] = String(line).split('|'), [, side, slot, name] = /^(p[1-4])([a-d]?): (.+)$/.exec(who) || [];
    if (!side) continue;
    let mon = `${side}: ${name}`;
    if (kind === '-curestatus' && !slot && !ill.has(mon)) {
      const possible = [...ill.keys()].filter(one => one.startsWith(side) && shown.get(one) === name && ill.get(one) === what);
      if (possible.length === 1) {
        mon = possible[0];
        out[i] = line.replace(who, () => mon);
      }
    }
    const enters = kind === 'switch' || kind === 'drag', token = enters ? hp : /^-(?:damage|heal|sethp)$/.test(kind) ? what : '';
    if (enters) shown.set(mon, String(lines[i]).split('|')[2].slice(5));
    if (kind === '-status') ill.set(mon, what);
    if (token) {
      const status = token.split(' ')[1];
      if (status && status !== 'fnt') ill.set(mon, status);
      else ill.delete(mon);
    }
    if (kind === '-curestatus' || kind === 'faint') ill.delete(mon);
  }
}

const idOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Every switch-in that could be an Illusion user in disguise: on a side whose
 * sheet has exactly one, a teammate of it shown coming in, as
 * `{ at, turn }` - the line's index and the turn it is in.
 */
export function illusionStays(lines, sheets) {
  const out = [];
  let turn = 0;
  for (const [at, line] of lines.entries()) {
    const parts = String(line).split('|');
    if (parts[1] === 'turn') turn = Number(parts[2]) || turn;
    if (parts[1] !== 'switch' && parts[1] !== 'drag') continue;
    const m = /^(p[1-4])[a-d]: (.+)$/.exec(parts[2] || '');
    const sheet = m && sheets?.[m[1]];
    const users = (sheet?.members || []).filter(p => p.illusion);
    if (users.length === 1 && m[2] !== users[0].name && sheet.members.some(p => p.name === m[2])) out.push({ at, turn });
  }
  return out;
}

// What leaves a Pokemon with another ability and says so with `|-activate|`.
export const GIVES_ABILITY = /^(?:(?:move: )?Skill Swap|ability: (?:Mummy|Lingering Aroma|Wandering Spirit))$/;

/** One hit on its way out: Showdown leaves the Illusion of a Pokemon being called back as it is. */
export const CALLED_BACK = /^\|-activate\|[^|]*\|move: Pursuit$/;

/**
 * The switch-ins `illusionStays` lists that nothing settles, as
 * `{ at, end, turn, slot, side, name }`. A stay is the Pokemon shown when it
 * took a hit from another Pokemon's move while Illusion was unsuppressed and
 * stood, with no `|replace|` after it - a hit always breaks Illusion, but on the way out - used a
 * move only its own sheet has, triggered an ability or Mega forme the Illusion
 * user cannot have, showed its own exact max HP and one no spread of the
 * Illusion user gives, or came in while the Illusion user was seen elsewhere or
 * had fainted. None is the Illusion user once as many other Pokemon have been
 * shown on its side as the side brought: it copies only a Pokemon brought with
 * it, so it was not brought. One read as the Illusion user is not listed. Any
 * other could have been either, so what it showed is evidence for neither.
 */
export function unsettledStays(lines, sheets) {
  const seen = unmaskIllusion(lines, sheets).lines.map(String);
  const revived = seen.some(l => l.includes('Revival Blessing'));
  const hasGas = seen.some(l => l.includes('Neutralizing Gas'));
  const brought = {};
  const others = { p1: new Set(), p2: new Set() };
  for (const line of seen) {
    const q = line.split('|');
    if (q[1] === 'teamsize') brought[q[2]] = Number(q[3]);
    const who = /^(p[1-4])[a-d]: (.+)$/.exec(q[2] || '');
    const zoroark = who && sheets?.[who[1]]?.members.find(p => p.illusion);
    if ((q[1] === 'switch' || q[1] === 'drag') && zoroark && who[2] !== zoroark.name) others[who[1]]?.add(who[2]);
  }
  const activeAt = (limit, side) => {
    const active = new Map();
    for (let i = 0; i < limit; i++) {
      const q = seen[i].split('|');
      const who = /^((p[1-4])[a-d]): (.+)$/.exec(q[2] || '');
      if (!who || who[2] !== side) continue;
      if (q[1] === 'faint') active.delete(who[1]);
      else if (q[1] === 'swap') active.clear();
      else if (['switch', 'drag', 'replace'].includes(q[1])) active.set(who[1], { name: who[3], revealed: q[1] === 'replace' });
    }
    return active;
  };
  const out = [];
  for (const stay of illusionStays(lines, sheets)) {
    const parts = seen[stay.at].split('|');
    const m = /^((p[1-4])[a-d]): (.+)$/.exec(parts[2] || '');
    if (!m) continue;
    const [, slot, side, name] = m;
    const zoroark = sheets[side].members.find(p => p.illusion);
    const shown = sheets[side].members.find(p => p.name === name);
    if (!shown || name === zoroark.name || others[side]?.size >= brought[side]) continue;
    const hp = /^\d+\/(\d+)/.exec(parts[4] || '');
    const zoroarkIs = (line) => {
      const who = /^(p[1-4])[a-d]: (.+)$/.exec(line.split('|')[2] || '');
      return !!who && who[1] === side && who[2] === zoroark.name;
    };
    // A max HP settles it only when no spread of the Illusion user gives it:
    // the sheets carry guesses, and the guess is not the Pokemon.
    const zoroarkCould = n => (zoroark.hpSpan ? n >= zoroark.hpSpan[0] && n <= zoroark.hpSpan[1] : n === zoroark.maxhp);
    const shownCould = n => (shown.hpSpan ? n >= shown.hpSpan[0] && n <= shown.hpSpan[1] : n === shown.maxhp);
    const active = activeAt(stay.at, side);
    let settled = !!(sheets[side].exact && hp && shownCould(Number(hp[1])) && !zoroarkCould(Number(hp[1])))
      // A publicly unmasked user cannot come in for itself. Do not rely
      // on a guessed identity in this slot. A swap clears the assignment.
      || [...active.entries()].some(([s, actor]) => actor.name === zoroark.name && (s !== slot || actor.revealed))
      || (!revived && seen.slice(0, stay.at).some(line => line.startsWith('|faint|') && zoroarkIs(line)));
    let mover = null;
    let suppressed = hasGas;
    let leaving = false;
    let abilitySpoiled = false;
    let moveSpoiled = false;
    let end = seen.length;
    for (let j = stay.at + 1; j < seen.length; j++) {
      const q = seen[j].split('|');
      if (q[1] === 'move') mover = q[2];
      if (!settled && zoroarkIs(seen[j])) settled = true;
      if (q[1] === 'swap' && String(q[2] || '').startsWith(side)) { end = j; break; }
      if (!abilitySpoiled && zoroark.abilities && (q[1] === '-weather' || q[1] === '-fieldstart')) {
        const ab = /\[from\] ability: ([^|]+)/.exec(seen[j]);
        if (ab && seen[j].includes(`[of] ${slot}: `) && !zoroark.abilities.has(idOf(ab[1]))) settled = true;
      }
      if (q[1] === '-activate' && GIVES_ABILITY.test(q[3]) && [`${slot}: `, `[of] ${slot}: `].some(who => q.some((field, i) => i > 1 && field.startsWith(who)))) abilitySpoiled = true;
      if (!String(q[2] || '').startsWith(`${slot}: `)) continue;
      if (['switch', 'drag', 'replace', 'faint'].includes(q[1])) { end = j; break; }
      if (q[1] === '-activate' && /^move: (Mimic|Sketch)$/.test(q[3] || '')) moveSpoiled = true;
      if (['-transform', '-formechange', '-terastallize', '-endability', 'detailschange'].includes(q[1])) {
        if (q[1] === 'detailschange' && zoroark.canMega === false && /-Mega\b/.test(q[3] || '')) settled = true;
        abilitySpoiled = true;
        if (q[1] === '-transform') moveSpoiled = true;
        if (q[1] === '-endability') suppressed = true;
      }
      if (q[1] === '-mega' && zoroark.canMega === false) settled = true;
      if (q[1] === '-ability') {
        if (seen[j].includes('[from]')) abilitySpoiled = true;
        else if (!abilitySpoiled && zoroark.abilities && q[3] && !zoroark.abilities.has(idOf(q[3]))) settled = true;
      }
      if (!abilitySpoiled && zoroark.abilities) {
        const ab = /\[from\] ability: ([^|]+)/.exec(seen[j]);
        if (ab && !seen[j].includes('[of]') && !zoroark.abilities.has(idOf(ab[1]))) settled = true;
      }
      if (CALLED_BACK.test(seen[j])) leaving = true;
      if (!settled && !suppressed && !leaving && q[1] === '-damage' && !seen[j].includes('[from]') && !/^0\b/.test(q[3] || '') && mover && mover !== q[2]) settled = true;
      if (!settled && !moveSpoiled && q[1] === 'move' && !seen[j].includes('[from]')) {
        const move = idOf(q[3]);
        if (move !== 'struggle' && shown.moves.has(move) && !zoroark.moves.has(move)) settled = true;
      }
    }
    if (!settled) out.push({ ...stay, end, slot, side, name });
  }
  return out;
}

// Showdown names the old position on the swap line. Follow both
// occupants from the next line, even when their displayed names agree.
function swapStays(stays, slot, position, at) {
  if (!/^[0-3]$/.test(position)) return;
  const other = slot.slice(0, 2) + 'abcd'[position];
  const a = stays.get(slot), b = stays.get(other);
  stays.delete(slot);
  stays.delete(other);
  for (const [stay, from, to] of [[a, slot, other], [b, other, slot]]) {
    if (!stay) continue;
    (stay.swaps ??= []).push([from, at + 1]);
    stays.set(to, stay);
  }
}

function rename(out, stay, slot, as, end) {
  let start = stay.at;
  for (const [pos, stop] of [...stay.swaps || [], [slot, end]]) {
    const escaped = `${pos}: ${stay.name}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(^|[| ])${escaped}(?=\\||$)`, 'g');
    for (let j = start; j < stop; j++) out[j] = String(out[j]).replace(pattern, (_, prefix) => `${prefix}${pos}: ${as}`);
    start = stop;
  }
}

/**
 * One side's disguises the sheet gives away. A stay - a Pokemon's time in a
 * slot, from its switch-in to the next - is the Illusion user's when it proves
 * it, and is not judged once something lets a Pokemon use moves not on its
 * sheet: Transform, Mimic, Sketch. Moves another effect called (`[from]`) and
 * Struggle prove nothing.
 */
function unmaskBySheet(out, side, sheet, disguises, forced) {
  const users = (sheet?.members || []).filter(m => m.illusion);
  if (!users.length) return;
  const single = users.length === 1 ? users[0] : null;
  const byName = new Map(sheet.members.map(m => [m.name, m]));
  const stays = new Map();
  const close = (slot, end) => {
    const stay = stays.get(slot);
    stays.delete(slot);
    if (!stay || stay.spoiled || !stay.proved && !stay.as && !stay.item) return;
    // With several users, try one whose trial set covers the whole stay.
    // This is a choice for playback only. No preview sheet settles it.
    const actor = single || users.find(user => (!stay.as || user.name === stay.as) && (!stay.item || user.item === stay.item) &&
      stay.moves.every(move => user.moves.has(move)));
    if (!actor) return;
    rename(out, stay, slot, actor.name, end);
    if (disguises[side] && !disguises[side].includes(stay.name)) disguises[side].push(stay.name);
  };
  for (let i = 0; i < out.length; i++) {
    const parts = String(out[i]).split('|');
    const m = /^(p[1-4][a-d]): (.+)$/.exec(parts[2] || '');
    if (!m || !m[1].startsWith(side)) continue;
    const [, slot, name] = m;
    const kind = parts[1];
    if (kind === 'switch' || kind === 'drag' || kind === 'replace') {
      close(slot, i);
      const shown = byName.get(name);
      if (kind === 'replace' || name === single?.name || !shown) continue;
      const hp = /^\d+\/(\d+)/.exec(parts[4] || '');
      const max = hp ? Number(hp[1]) : null;
      // A max HP proves the disguise only when no spread of the Pokemon shown
      // gives it: the sheets carry guesses, and the guess is not the Pokemon.
      const could = (who, n) => (who.hpSpan ? n >= who.hpSpan[0] && n <= who.hpSpan[1] : n === who.maxhp);
      stays.set(slot, {
        at: i, name, spoiled: false,
        moves: single ? null : [],
        // A playback trial can name which user to try at this entrance.
        as: !single && forced?.get?.(i),
        proved: single && (forced?.has(i) || sheet.exact && max && !could(shown, max) && could(single, max)),
      });
      continue;
    }
    if (kind === 'swap') { swapStays(stays, slot, parts[3], i); continue; }
    const stay = stays.get(slot);
    if (!stay || name !== stay.name) continue;
    if (kind === 'faint') { close(slot, i + 1); continue; }
    // A trial item can name a different actor even on a silent stay.
    // Preview sheets do not carry trial items.
    if (!single && !stay.as && kind === '-item' && parts.length === 4) {
      const item = idOf(parts[3]);
      if (byName.get(name).item !== item && users.some(user => user.item === item)) stay.item = item;
    }
    if (kind === '-transform' || (kind === '-activate' && /^move: (Mimic|Sketch)$/.test(parts[3] || ''))) stay.spoiled = true;
    // A refused action can still name the chosen move. With multiple
    // disguisers use it to pick a trial actor only. A refusal after
    // the user's own move may belong to a called move.
    const refused = !single && kind === 'cant' && parts[4] && !/^ability: /.test(parts[3]) &&
      !parts[4].startsWith('[') && !out[i - 1]?.startsWith(`|move|${parts[2]}|`);
    if ((kind === 'move' || refused) && !out[i].includes('[from]')) {
      const move = idOf(parts[refused ? 4 : 3]);
      const shown = byName.get(stay.name);
      if (move === 'struggle') continue;
      stay.moves?.push(move);
      if (!shown.moves.has(move) && (!single || single.moves.has(move))) stay.proved = true;
    }
  }
  for (const slot of [...stays.keys()]) close(slot, out.length);
}

/** First position where two line arrays disagree, or null if identical. */
export function firstDivergence(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) return { index: i, expected: a[i], actual: b[i] };
  }
  return null;
}
