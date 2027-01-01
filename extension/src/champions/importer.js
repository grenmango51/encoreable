import * as store from '../store.js';

const $ = id => document.getElementById(id);
const video = $('video'),
  extension = location.protocol === 'chrome-extension:';
if (extension) $('home').href = 'recordings.html';
const fields = [
  'layout',
  'format',
  'date',
  'start',
  'end',
  'rate',
  'x',
  'y',
  'w',
  'h',
  'order0',
  'order1',
  'timeline',
  'team0',
  'team1',
];
const cards = [[], []];
const hpEdits = new Map();
let events = [],
  derived,
  recording,
  source,
  ocr,
  sim,
  busy = false,
  stop = false,
  clipEnd = Infinity;
video.ontimeupdate = () => {
  if (video.currentTime >= clipEnd) {
    video.pause();
    clipEnd = Infinity;
  }
};
const name = () => 'Champions-' + new Date().toISOString().slice(0, 10);
const stamp = t => {
  const ticks = Math.round(10 * t);
  return Math.floor(ticks / 600) + ':' + ((ticks % 600) / 10).toFixed(1).padStart(4, '0');
};
function status(text = '', error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}
function invalidate() {
  $('result').hidden = true;
  if (recording) {
    recording = null;
    showSignals();
  }
}
function controls() {
  for (const el of document.querySelectorAll('button,input,textarea,select')) {
    if (!['stop', 'cancel'].includes(el.id)) el.disabled = busy;
  }
  $('scan').disabled = busy || !video.videoWidth;
  $('build').disabled = busy || (!$('order0').value.trim() && !$('team0').value.trim() && !$('timeline').value.trim());
  $('derive').disabled = busy || !events.length;
  $('download').disabled = busy || !events.length;
  video.controls = !busy;
}
async function task(fn) {
  if (busy) return;
  busy = true;
  controls();
  status();
  try {
    await fn();
  } catch (error) {
    status(error.message.split('\n')[0], true);
  } finally {
    busy = false;
    $('stop').hidden = $('cancel').hidden = true;
    controls();
    ocr?.close();
    ocr = null;
  }
}
function worker(path) {
  const thread = new Worker(path);
  let rejectCurrent;
  return {
    call(method, args = [], data = {}, transfer = []) {
      return new Promise((resolve, reject) => {
        rejectCurrent = reject;
        thread.onerror = e => reject(new Error(e.message || 'Cannot start ' + path));
        thread.onmessage = ({ data }) => {
          if (data.push === 'progress') status(data.line);
          if (!data.push) data.error ? reject(new Error(data.error)) : resolve(data.result);
        };
        thread.postMessage({ id: 1, method, args, ...data }, transfer);
      });
    },
    close() {
      thread.terminate();
      rejectCurrent?.(new Error('Cancelled.'));
    },
  };
}
const invoke = (method, ...args) => (sim ??= worker('sim-worker.js')).call(method, args);
function save(data, ext) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  link.download = name() + ext;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function seek(time) {
  if (video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.001) return;
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', done);
      if (video.readyState < 2 || video.seeking || video.error)
        reject(new Error('Cannot read this frame. Try another video encoding.'));
      else resolve();
    };
    const timer = setTimeout(done, 15000);
    video.addEventListener('seeked', done);
    video.addEventListener('error', done);
    video.currentTime = time;
  });
}
// Decode forwards between samples. Repeated seeks on a long GOP can cost
// several seconds per frame. Pause at each sample for worker backpressure.
async function advance(time) {
  if (document.hidden || !video.requestVideoFrameCallback || video.currentTime > time || time - video.currentTime > 1.1)
    return seek(time);
  if (video.currentTime >= time - 0.02) return;
  await new Promise(resolve => {
    let frame;
    function finish() {
      clearTimeout(timer);
      video.cancelVideoFrameCallback(frame);
      video.pause();
      resolve();
    }
    function check(_, info) {
      if (info.mediaTime >= time - 0.02 || stop) finish();
      else frame = video.requestVideoFrameCallback(check);
    }
    const timer = setTimeout(finish, 1400);
    frame = video.requestVideoFrameCallback(check);
    video.play().catch(finish);
  });
  if (Math.abs(video.currentTime - time) > 0.19 && !stop) await seek(time);
}
function crop() {
  const a = ['x', 'y', 'w', 'h'].map(id => Number($(id).value));
  if (a.every(v => !v)) return;
  if (a.some(v => v < 0) || !a[2] || !a[3] || a[0] + a[2] > video.videoWidth || a[1] + a[3] > video.videoHeight)
    throw new Error('Crop must be inside the video frame.');
  return a;
}
async function recognize(bitmap, options = {}) {
  return (ocr ??= worker('ocr-worker.js')).call('read', [], { bitmap, ...options }, [bitmap]);
}
const hpKey = h => [h.turn, h.side, h.species].join('/');
function reviewNotes() {
  const review = [...derived.warnings];
  for (const [k, note] of Object.entries(derived.hpWarnings)) if (!hpEdits.has(k)) review.push(note);
  for (const [k, value] of hpEdits) {
    const [turn, side, species] = k.split('/');
    review.push(
      'Turn ' +
        turn +
        ' • P' +
        (Number(side) + 1) +
        ' ' +
        species +
        ' • ' +
        (value === 'ignore' ? 'HP ignored in review' : 'HP set to ' + value + ' in review'),
    );
  }

  return review;
}
function reviewHP() {
  const groups = new Map();
  for (const h of derived?.hp || []) {
    if (!h.opening && !h.alternative) continue;
    const k = hpKey(h);
    if (!groups.has(k)) groups.set(k, new Map());
    groups.get(k).set(h.value, h);
  }
  for (const k of hpEdits.keys()) if (!groups.has(k)) hpEdits.delete(k);
  $('health').hidden = !groups.size;
  $('hpRows').replaceChildren();
  let conflicts = 0;
  for (const [k, readings] of groups) {
    const choices = [...readings.values()].sort((a, b) => Number(b.opening) - Number(a.opening));
    const h = choices[0];
    const label = document.createElement('label');
    label.textContent = 'T' + h.turn + ' · P' + (h.side + 1) + ' ' + h.species;
    if (choices.length > 1) {
      conflicts++;
      label.className = 'warning';
    }
    const select = document.createElement('select');
    select.disabled = busy;
    for (const c of choices) select.add(new Option(c.value + ' · ' + stamp(c.time), c.value));
    select.add(new Option('Ignore', 'ignore'));
    if (hpEdits.has(k)) {
      select.value = hpEdits.get(k);
      if (select.selectedIndex < 0) {
        select.selectedIndex = 0;
        hpEdits.delete(k);
      }
    }
    select.onchange = () => {
      if (select.selectedIndex === 0) hpEdits.delete(k);
      else hpEdits.set(k, select.value);
      $('warnings').textContent = reviewNotes().join('\n');
      invalidate();
    };
    label.append(select);
    $('hpRows').append(label);
  }
  $('hpCount').textContent =
    'Review HP · ' + groups.size + ' readings' + (conflicts ? ' · ' + conflicts + ' with alternatives' : '');
}
function selectedHP() {
  return derived.hp.flatMap(h => {
    const value = hpEdits.get(hpKey(h));
    if (!value || (!h.opening && !h.alternative)) return [h];
    if (value !== h.value) return [];
    return [{ ...h, opening: true, alternative: false, reviewed: true }];
  });
}
function showSignals() {
  const effects = recording?.champions.effects || derived?.effects || [];
  const unread = derived?.unread || [];
  const mid = (recording?.champions.endpoints || derived?.endpoints || []).map(e => ({
    ...e,
    channel: 'hp',
    text: e.species + ' · ' + e.value + ' after ' + e.move,
    mismatch: e.simulation !== undefined && e.simulation !== e.value,
  }));
  const unresolved =
    mid.filter(e => e.mismatch).length + effects.filter(e => e.simulation === null).length + unread.length;
  $('messages').hidden = !effects.length && !unread.length && !mid.length;
  $('signalCount').textContent =
    'Battle messages · ' +
    effects.length +
    ' effects · ' +
    mid.length +
    ' HP changes' +
    (unresolved ? ' · ' + unresolved + ' to review' : '');
  $('signals').replaceChildren();
  for (const e of [...effects, ...unread, ...mid].sort((a, b) => a.time - b.time)) {
    const missing = e.channel === 'hp' ? e.mismatch : e.simulation === null || !e.alternatives;
    if (!missing && $('unresolved').checked) continue;
    const button = document.createElement('button');
    if (missing) button.className = 'warning';
    button.textContent = stamp(e.time) + ' · ' + (e.turn ? 'T' + e.turn : 'Leads') + ' · ' + e.text;
    const note = document.createElement('small');
    const choices = e.alternatives?.map(a =>
      [a.species, a.stat, a.item || a.ability || a.effect, a.kinds?.join(' / ')].filter(Boolean).join(' · '),
    );
    note.textContent =
      e.channel === 'hp'
        ? e.simulation === undefined
          ? 'Check the last visible frame'
          : e.simulation === null
            ? 'No matching hit'
            : 'Simulated HP · ' + e.simulation
        : e.simulation ||
          [missing ? (choices ? 'No matching line' : 'Unread') : '', ...new Set(choices)].filter(Boolean).join(' · ');
    button.append(note);
    button.onclick = () =>
      task(async () => {
        const i = events.findIndex(
          r =>
            r.time >= e.time &&
            r.time <= (e.until ?? e.time) &&
            r.kind === (e.channel || 'message') &&
            (r.text === e.text ||
              r.alternatives?.some?.(a => a.text === e.text) ||
              (e.channel === 'hp' && r.side === e.side) ||
              e.text.startsWith(r.text + ' ')),
        );
        if (i >= 0) editReading(i);
        if (!video.videoWidth) {
          if (i < 0) throw new Error('Choose the matching video to review its frames.');
          $('correction').scrollIntoView({ block: 'nearest' });
          return;
        }
        video.pause();
        clipEnd = Infinity;
        await seek(Math.max(0, e.time - 1.5));
        video.scrollIntoView({ block: 'nearest' });
        clipEnd = Math.min(e.time + 4, video.duration);
        await video.play();
      });
    $('signals').append(button);
  }
  if (!$('signals').childElementCount) $('signals').textContent = 'No outstanding messages.';
}
$('unresolved').onchange = showSignals;
$('exportEvidence').onclick = () =>
  save(
    {
      championsObservations: 1,
      layout: $('layout').value,
      format: $('format').value,
      timeline: $('timeline').value,
      order: [$('order0').value, $('order1').value],
      ...Object.fromEntries(
        ['times', 'effects', 'endpoints', 'unread', 'critical', 'faints', 'winner', 'forfeit', 'hints'].map(k => [
          k,
          derived[k],
        ]),
      ),
      hp: selectedHP(),
      frames: events,
    },
    '.observations.json',
  );

let editing;
function editReading(i) {
  const e = events[i];
  editing = i;
  $('readings').open = true;
  $('correction').hidden = false;
  $('correctText').value = e.text;
  $('correctLabel').textContent = stamp(e.time) + ' · Original ' + e.kind + ' · ' + (e.original ?? e.text);
}
function revise(mode) {
  return task(async () => {
    const e = events[editing];
    if (!e) return;
    const before = derived;
    const original = e.original ?? e.text;
    const text = mode === 'reset' ? original : mode === 'ignore' ? '' : $('correctText').value.trim();
    if (
      e.kind === 'hp' &&
      mode === 'apply' &&
      !($('layout').value === 'broadcast' || e.side === 1 ? /^(?:100|\d{1,2})%?$/ : /^\d{1,3}\/[12]\d{2}$/).test(text)
    )
      throw new Error('Enter HP in the form shown on the card, such as 64% or 117/192.');
    const next = events.slice();
    next[editing] = { ...e, text, original };
    const updated = await invoke('interpret', $('format').value, next, $('layout').value, teams());
    if ($('timeline').value === before.timeline) $('timeline').value = updated.timeline;
    for (const i of [0, 1]) if ($('order' + i).value === before.order[i]) $('order' + i).value = updated.order[i];
    invalidate();
    derived = updated;
    events = next;
    evidence();
    reviewActions();
    $('warnings').textContent = reviewNotes().join('\n');
    status('Reading updated. Check the timeline before simulating.');
  });
}
$('applyText').onclick = () => revise('apply');
$('discardText').onclick = () => revise('ignore');
$('resetText').onclick = () => revise('reset');
function reviewActions() {
  showSignals();
  reviewHP();
  $('clips').replaceChildren();
  $('actions').hidden = !derived?.times.length;
  if (!derived?.times.length) return;
  const lines = derived.timeline.split('\n');
  const current = $('timeline').value.split('\n');
  const names = [
    ...new Set(
      [0, 1].flatMap(i =>
        $('order' + i)
          .value.split(',')
          .map(s => s.trim())
          .filter(Boolean),
      ),
    ),
  ];
  let unknown = 0;
  for (const [i, time] of derived.times.entries()) {
    const button = document.createElement('button');
    const [turn, , actor, move] = lines[i].split('|').map(s => s.trim());
    button.textContent = stamp(time) + ' · T' + turn + ' ' + actor + ' ' + move;
    button.onclick = () =>
      task(async () => {
        if (!video.videoWidth) throw new Error('Choose the matching video to review its frames.');
        video.pause();
        clipEnd = Infinity;
        await seek(Math.max(0, time - 1.5));
        video.scrollIntoView({ block: 'nearest' });
        clipEnd = Math.min(time + 6, video.duration);
        await video.play();
      });
    const row = document.createElement('div');
    row.append(button);
    // A clip still refers to its original action after a manual edit.
    // Avoid attaching a dropdown to a different move or a shifted line.
    const parts = current[i]?.split('|').map(s => s.trim());
    const same =
      parts &&
      parts.length >= 4 &&
      parts.length <= 5 &&
      parts.slice(0, 4).every((part, j) => part === lines[i].split('|')[j].trim());
    if (derived.targetable[i] && same) {
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Target for ' + button.textContent);
      const target = parts[4] || '';
      if (!target) unknown++;
      select.add(new Option('Unknown', ''));
      for (const name of new Set([...names, target])) if (name) select.add(new Option(name, name));
      select.value = target;
      select.classList.toggle('warning', !target);
      select.onchange = () => {
        const updated = $('timeline').value.split('\n');
        if (updated[i] !== current[i]) return reviewActions();
        updated[i] = [...parts.slice(0, 4), select.value].join(' | ').trim();
        $('timeline').value = updated.join('\n');
        invalidate();
        reviewActions();
        $('clips').children[i].querySelector('select')?.focus({ preventScroll: true });
      };
      row.append(select);
    }
    $('clips').append(row);
  }
  $('clipCount').textContent = 'Review action clips and targets' + (unknown ? ' · ' + unknown + ' unknown' : '');
}
for (const id of ['timeline', 'order0', 'order1'])
  $(id).addEventListener('change', () => {
    if (derived) reviewActions();
  });
$('filter').oninput = () => {
  const text = $('filter').value.toLowerCase();
  for (const row of $('evidence').children) row.hidden = !row.textContent.toLowerCase().includes(text);
};
function evidence() {
  $('correction').hidden = true;
  editing = undefined;
  const box = $('evidence');
  box.replaceChildren();
  $('filter').value = '';
  $('readCount').textContent = events.length + ' frame readings · select one to seek';
  for (const [i, e] of events.entries()) {
    const button = document.createElement('button');
    const text =
      e.slots?.map(s => s.species.text).join(', ') ||
      e.moves?.map(m => m.text).join(', ') ||
      e.text ||
      (e.original ? 'Ignored · ' + e.original : '');
    button.textContent = [stamp(e.time), e.kind, e.side != null ? 'P' + (e.side + 1) : '', e.owner, text]
      .filter(Boolean)
      .join(' · ');
    if (e.confidence != null) {
      const meter = document.createElement('small');
      meter.textContent =
        'OCR confidence ' +
        e.confidence +
        '/100' +
        (e.original != null && e.original !== e.text ? ' · edited from ' + e.original : '') +
        (e.alternativeText && e.alternativeText !== e.text ? ' · alternative ' + e.alternativeText : '');
      if (Array.isArray(e.alternatives))
        meter.textContent += ' · also read ' + e.alternatives.map(r => r.text).join(' / ');
      button.append(meter);
    }
    button.onclick = () =>
      task(async () => {
        if (['message', 'effect', 'hp'].includes(e.kind)) {
          editReading(i);
          $('correction').scrollIntoView({ block: 'nearest' });
          if (!video.videoWidth) return;
        }
        if (!video.videoWidth) throw new Error('Choose the matching video to review its frames.');
        video.pause();
        clipEnd = Infinity;
        await seek(e.time);
        video.scrollIntoView({ block: 'nearest' });
      });
    box.append(button);
  }
}
const teams = () => [$('team0').value, $('team1').value];
async function derive() {
  invalidate();
  const result = await invoke('interpret', $('format').value, events, $('layout').value, teams());
  derived = result;
  $('warnings').textContent =
    reviewNotes().join('\n') || (!result.timeline ? 'No moves found. Check the crop, view and language.' : '');
  $('timeline').value = result.timeline;
  result.order.forEach((v, i) => ($('order' + i).value = v));
  reviewActions();
}
function clear() {
  events = [];
  hpEdits.clear();
  derived = null;
  reviewActions();
  $('timeline').value = $('order0').value = $('order1').value = $('warnings').textContent = '';
  invalidate();
  evidence();
}
$('file').onchange = () => {
  const file = $('file').files[0];
  if (!file) return;
  if (source) {
    URL.revokeObjectURL(source);
    clear();
  }
  invalidate();
  clipEnd = Infinity;
  video.src = source = URL.createObjectURL(file);
  $('scan').disabled = true;
  status();
};
video.onloadedmetadata = () => {
  if (!events.length) {
    $('end').value = video.duration.toFixed(1);
    $('start').value = '0';
  }
  $('progress').textContent = video.videoWidth + ' × ' + video.videoHeight + ' · ' + stamp(video.duration);
  controls();
};
video.onerror = () => status('This browser cannot decode the video. Try MP4 or WebM.', true);
$('scan').onclick = () =>
  task(async () => {
    const from = Number($('start').value),
      end = Math.min(video.duration, Number($('end').value));
    if (!Number.isFinite(end) || from < 0 || !(from < end))
      throw new Error('Choose a start before the end of the video.');
    const area = crop(),
      layout = $('layout').value,
      rate = Number($('rate').value);
    if (![1, 2, 3, 4].includes(rate)) throw new Error('Choose a sample rate.');
    video.pause();
    clipEnd = Infinity;
    clear();
    stop = false;
    $('stop').hidden = $('meter').hidden = false;
    video.playbackRate = 3;
    const previous = new Map();
    try {
      for (let n = 0; !stop; n++) {
        const time = from + n / rate;
        if (time >= end) break;
        if (!n) await seek(time);
        else await advance(time);
        const readings = await recognize(await createImageBitmap(video), {
          time: video.currentTime,
          layout,
          crop: area,
          reset: !n,
        });
        for (const e of readings) {
          const key = [e.kind, e.side, e.slot].join();
          const value = JSON.stringify({ ...e, time: 0, confidence: 0 });
          const prev = previous.get(key);
          // Retain a stable display periodically, even during a long
          // decision. Count from the last saved sample, not the last frame.
          if (!prev || prev.value !== value || time - prev.time >= 4) {
            previous.set(key, { time, value });
            events.push(e);
          }
        }
        $('meter').value = Math.min(1, (time + 1 / rate - from) / (end - from));
        $('progress').textContent = stamp(time) + ' / ' + stamp(end) + ' · ' + events.length + ' readings';
        if (events.length >= 12000) {
          stop = true;
          break;
        }
      }
    } finally {
      video.pause();
      video.playbackRate = 1;
      evidence();
      if (events.length) await derive();
    }
    status(stop ? 'Scan stopped. Review the partial reading.' : 'Scan complete. Check the timeline before simulating.');
  });
$('stop').onclick = () => {
  stop = true;
};
$('derive').onclick = () => task(derive);
$('download').onclick = () =>
  save(
    {
      championsDraft: 1,
      hpEdits: Object.fromEntries(hpEdits),
      attempts: Number($('attempts').value),
      fields: Object.fromEntries(fields.map(id => [id, $(id).value])),
      events,
    },
    '.champions.json',
  );
$('load').onchange = () =>
  task(async () => {
    const file = $('load').files[0];
    $('load').value = '';
    if (!file || file.size > 12000000) throw new Error('Choose a Champions draft under 12 MB.');
    const d = JSON.parse(await file.text());
    if (
      d.championsDraft !== 1 ||
      !Array.isArray(d.events) ||
      d.events.length > 12000 ||
      d.events.some(
        e =>
          !e ||
          !Number.isFinite(e.time) ||
          e.time < 0 ||
          typeof e.kind !== 'string' ||
          (e.side != null && ![0, 1].includes(e.side)) ||
          (e.slot != null && ![0, 1].includes(e.slot)),
      ) ||
      !fields.every(k => typeof d.fields?.[k] === 'string')
    )
      throw new Error('Choose a Champions video draft.');
    clear();
    cards.forEach((c, i) => {
      c.length = 0;
      $('card' + i).textContent = '';
    });
    for (const k of fields) $(k).value = d.fields[k];
    if ([8, 24, 96, 384].includes(d.attempts)) $('attempts').value = String(d.attempts);
    events = d.events;
    for (const [k, v] of Object.entries(d.hpEdits || {}))
      if (typeof v === 'string' && /^[1-9]\d?\/[01]\/.+/.test(k)) hpEdits.set(k, v);
    evidence();
    derived = await invoke('interpret', $('format').value, events, $('layout').value, teams());
    reviewActions();
    $('warnings').textContent = reviewNotes().join('\n');
    status('Draft loaded. Choose the original video to review frames.');
  });
for (const i of [0, 1]) {
  const section = document.createElement('details');
  section.open = !i;
  section.innerHTML =
    '<summary>Player ' +
    (i + 1) +
    '</summary><div class="bar"><label class="file">Read screenshots<input type="file" accept="image/*" multiple></label><button>Read current frame</button><button>Clear team</button></div><p class="warning" id="card' +
    i +
    '"></p><textarea id="team' +
    i +
    '" aria-label="Player ' +
    (i + 1) +
    ' team" rows="5" spellcheck="false" placeholder="Showdown team export"></textarea>';
  $('teams').append(section);
  const input = section.querySelector('input'),
    [frame, reset] = section.querySelectorAll('button');
  async function add(images) {
    invalidate();
    status('Reading team cards…');
    for (const img of images) {
      const card = await recognize(await createImageBitmap(img), img === video ? { crop: crop() } : {});
      if (card.slots.filter(s => s.species.text.length > 2).length < 3)
        throw new Error('Use a full team summary showing six cards.');
      const current = cards[i].findIndex(c => c.stats === card.stats);
      if (current >= 0) cards[i][current] = card;
      else cards[i].push(card);
    }
    const result = await invoke('cardsToTeam', $('format').value, cards[i]);
    if (!result.text.trim()) throw new Error('No Pokémon recognized. Use a full team summary in English.');
    $('team' + i).value = result.text;
    $('card' + i).textContent = result.warnings.join('\n');
    status(
      'Player ' +
        (i + 1) +
        ' • read ' +
        cards[i].map(c => (c.stats ? 'Stat Points' : 'moves and equipment')).join(' and ') +
        '.',
    );
  }
  input.onchange = () =>
    task(async () => {
      try {
        await add([...input.files]);
      } finally {
        input.value = '';
      }
    });
  frame.onclick = () =>
    task(async () => {
      video.pause();
      if (!video.videoWidth) throw new Error('Choose a video first.');
      await add([video]);
    });
  reset.onclick = () => {
    cards[i] = [];
    $('team' + i).value = $('card' + i).textContent = '';
    invalidate();
    controls();
  };
  section.onpaste = e => {
    if (busy) return;
    const images = [...e.clipboardData.files].filter(f => f.type.startsWith('image/'));
    if (images.length) {
      e.preventDefault();
      task(() => add(images));
    }
  };
}
for (const id of [...fields, 'attempts'])
  $(id).addEventListener('input', () => {
    invalidate();
    controls();
  });
controls();
$('build').onclick = () =>
  task(async () => {
    invalidate();
    status('Trying legal teams, choices and rolls…');
    $('cancel').hidden = false;
    const format = $('format').value,
      layout = $('layout').value;
    derived = await invoke('interpret', format, events, layout, teams());
    reviewHP();
    const result = await invoke('championsBattle', {
      ...derived,
      hp: selectedHP(),
      format,
      layout,
      teams: teams(),
      date: $('date').value,
      order: [$('order0').value, $('order1').value],
      timeline: $('timeline').value,
      attempts: Number($('attempts').value),
    });
    recording = result.recording;
    const details = recording.champions;
    showSignals();
    details.observations = events;
    details.hpEdits = Object.fromEntries(hpEdits);
    details.battleDate = $('date').value || null;
    details.span = [Number($('start').value), Number($('end').value)];
    details.teamsSupplied = teams().map(text => Boolean(text.trim()));
    const review = reviewNotes();
    details.review = [...review, ...[$('card0'), $('card1')].map(e => e.textContent).filter(Boolean)];
    $('summary').textContent =
      details.matched +
      ' of ' +
      details.count +
      ' move lines matched in order. ' +
      details.completed +
      (details.completed === 1 ? ' turn' : ' turns') +
      ' simulated. ' +
      details.matchedHP +
      ' of ' +
      details.checkedHP +
      ' checked HP readings matched. ' +
      details.matchedEffects +
      ' of ' +
      details.effects.length +
      ' effect readings matched. ' +
      details.pinnedDraws +
      (details.pinnedDraws === 1 ? ' simulated roll adjusted.' : ' simulated rolls adjusted.');
    $('issues').textContent = [...details.warnings, ...details.review].join('\n');
    $('sets').textContent = details.teams.join('\n');
    $('log').textContent = result.log.join('\n');
    $('result').hidden = false;
    $('result').scrollIntoView({ block: 'nearest' });
    status();
  });
$('cancel').onclick = () => {
  sim?.close();
  sim = null;
};
$('export').onclick = () => save(recording, '.log.json');
$('play').onclick = () =>
  task(async () => {
    const saved = await store.put({ name: name() + '.log.json', text: JSON.stringify(recording), source: 'champions' });
    const request = { op: 'open', recordingId: saved.id, turn: 1 };
    if (extension) {
      const reply = await chrome.runtime.sendMessage(request);
      if (!reply?.ok) throw new Error(reply?.error || 'Open the saved game from Recordings.');
    } else {
      sessionStorage.setItem('encoreable-open', JSON.stringify(request));
      location.assign('/battle.html');
    }
  });
