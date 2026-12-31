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
const request = JSON.parse(sessionStorage.getItem('encoreable-open') || 'null');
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
  if (!request) return location.replace('/');
  if (request.recordingId) {
    const row = await store.get(request.recordingId);
    if (!row) throw new Error('Recording unavailable.');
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
