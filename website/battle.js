import * as store from '../extension/src/store.js';

// Use the Showdown room and controls without logging into a server.
Object.assign(App.prototype, {
  down: true, initializeConnection() {}, initializeCCPAIntercept() {}, send() {},
});
Config.server = Config.defaultserver;
// The upstream test client replaces jQuery requests with a login proxy.
// Keep loads on this static origin and never initialise the login proxy.
const { get, post } = jQuery;
Storage.whenAppLoaded(() => Object.assign(jQuery, { get, post }));
Storage.prefs('mute', true);
window.app = new App();
document.getElementById("header").insertAdjacentHTML("beforeend", '<a class="home" href="/">← Encoreable</a>');
app.singlePanelMode = true;
app.updateLayout();
async function openRequest() {
  const params = new URLSearchParams(location.search);
  if (params.get('demo') !== 'worlds-2026') return JSON.parse(sessionStorage.getItem('encoreable-open') || 'null');
  const response = await fetch('/worlds-2026-game-3.log.json');
  if (!response.ok) throw new Error('Example unavailable.');
  const text = await response.text();
  const saved = await store.put({name:'Worlds 2026 final - Game 3 (reconstruction).log.json', text});
  const turn = Number(params.get('turn'));
  const valid = Number.isInteger(turn) && turn >= 1 && turn <= saved.turns;
  history.replaceState(null, '', '/battle');
  return {recordingId:saved.id, turn:valid ? turn : 1, resume:!valid};
}
const status = document.getElementById('startup');
window.addEventListener('message', async event => {
  if (event.source !== window || event.origin !== location.origin) return;
  const msg = event.data;
  if (!['save-recording','set-games'].includes(msg?.encoreable)) return;
  const save = msg.encoreable === 'save-recording';
  const reply = { encoreable:save ? 'saved' : 'set-games-found', replyId:msg.replyId };
  try { reply.result = save ? await store.put(msg) : await store.ofSet(msg.set); }
  catch (err) { reply.error = err.message; }
  window.postMessage(reply, location.origin);
});
async function open() {
  const request = await openRequest();
  if (!request) return location.replace('/');
  if (request.recordingId) {
    const row = await store.get(request.recordingId);
    if (!row) throw new Error('Recording unavailable.');
    if (row.champions) {
      const details = JSON.parse(row.text).champions;
      const link = document.createElement('a');
      link.className = 'video-review';
      link.textContent = 'Video simulation';
      if (details.fields && Array.isArray(details.playerLog)) {
        link.target = '_blank';
        link.rel = 'noopener';
        link.addEventListener('click', event => event.stopPropagation());
        link.href = '/champions.html?review=' + encodeURIComponent(row.id);
        const partial = details.matched !== details.count || details.warnings?.some?.(w => typeof w === 'string' && w.includes('extra move')) ||
          (details.observedWinner != null && details.observedWinner !== details.simulatedWinner);
        link.textContent = (partial ? 'Partial simulation' : 'Video simulation') + ' · Review';
        link.title = 'Review the video readings, guessed sets and differences from the recording';
        if (partial) link.classList.add('partial');
      }
      document.getElementById('header').append(link);
    }
    request.recording = {text:row.text, name:row.name, replay:row.source?.split('/')[1]};
  }
  status.hidden = true;
  try {
    const opened = await encoreable.openLocal(request);
    if (!opened) location.replace('/');
    else if (request.recordingId) sessionStorage.setItem('encoreable-open',JSON.stringify({recordingId:request.recordingId,resume:true}));
  } catch (err) {
    console.error(err);
    status.hidden = false;
    status.textContent = /fetch|unavailable/i.test(err.message) ? 'Replay unavailable. Check your connection or the link.'
      : 'Could not open this battle. Try a different replay or import the teams.';
  }
}
open().catch(err => { status.textContent = err.message; });
