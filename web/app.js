import { NOTE_NAMES, PITCH_PAD_NOTES, normalizeHost, recallTarget } from '/prime-api.mjs';

const STORAGE_KEY = 'headrush-prime-controller-web-v1';
const demoEffects = [
  ['Drop Tune', 'ON'], ['Up Tune', 'OFF'], ['Compressor', 'ON'], ['Acoustic Sim', 'OFF'],
  ['Distortion', 'OFF'], ['Chorus', 'OFF'], ['Amp', 'ON'], ['Cab', 'ON'], ['EQ', 'ON'],
  ['Delay', 'OFF'], ['Reverb', 'ON'], ['Volume', 'ON'], ['Empty', 'EMPTY'], [null, 'UNKNOWN'],
].map(([name, state], index) => ({ number: index + 1, name, state, evidence: state === 'UNKNOWN' ? 'UNKNOWN' : 'LAST_KNOWN' }));

const demoState = () => ({
  setlists: [{
    id: 'demo-sunday-service', date: '2026-12-06', title: 'Sunday service',
    songs: [
      { id: 'demo-amazing-grace', name: 'Amazing Grace', roots: ['G'] },
      { id: 'demo-holy-holy', name: 'Holy, Holy, Holy', roots: ['D#', 'E', 'F#'] },
      { id: 'demo-be-thou', name: 'Be Thou My Vision', roots: ['D', 'E'] },
      { id: 'demo-abide', name: 'Abide with Me', roots: ['F'] },
      { id: 'demo-how-great', name: 'How Great Thou Art', roots: ['G', 'A'] },
      { id: 'demo-doxology', name: 'Doxology', roots: ['C'] },
    ],
  }],
  selectedSetlistId: 'demo-sunday-service',
  selectedSongId: 'demo-holy-holy',
  selectedRootIndex: 0,
  playingRoot: 'G',
  channel: 1,
  host: 'headrushprime.local',
  demoMode: true,
});

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.setlists)) return { ...demoState(), ...saved };
  } catch { /* Restore the starter setlist if browser storage is unavailable. */ }
  return demoState();
}

const state = loadState();
let primeConnection = null;
let effectsSnapshot = null;
let midiAccess = null;
let midiOutput = null;
let overwritePreview = null;
let restorePreview = null;
let backupRows = [];
let setlistEditId = null;
let songEditId = null;

const $ = (selector) => document.querySelector(selector);
const el = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const uuid = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const displayNote = (note) => String(note).replaceAll('#', '♯');
const formatOffset = (offset) => offset > 0 ? `+${offset}` : `${offset}`;
const activeSetlist = () => state.setlists.find((item) => item.id === state.selectedSetlistId) ?? null;
const selectedSong = () => activeSetlist()?.songs.find((item) => item.id === state.selectedSongId) ?? null;

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function setNotice(message, kind = '') {
  const notice = el('notice');
  notice.textContent = message;
  notice.className = `notice ${kind}`.trim();
}

function render() {
  save();
  renderMode();
  renderSetlists();
  renderSongs();
  renderRoots();
  renderPitchPads();
  renderEffects();
  el('prime-host').value = state.host;
  el('midi-channel').value = String(state.channel);
  el('device-title').textContent = primeConnection?.rigName || (state.demoMode ? 'Demo pedal · no device connected' : 'Connect to your Prime');
  el('device-detail').textContent = primeConnection
    ? `${primeConnection.deviceName} · firmware ${primeConnection.firmware || 'unknown'} · rig ${primeConnection.rigName}`
    : 'The Prime and this PC must be on the same Wi-Fi.';
  el('device-badge').textContent = primeConnection ? 'PRIME CONNECTED' : 'PRIME OFFLINE';
  el('device-badge').className = `badge ${primeConnection ? 'connected' : 'muted'}`;
  el('effects-rig').textContent = effectsSnapshot?.rigName ?? (state.demoMode ? 'Demo rig' : 'Not synced');
  renderMidiOutputs();
}

function renderMode() {
  el('mode-badge').textContent = state.demoMode ? 'DEMO' : 'LIVE';
  el('mode-badge').className = `badge ${state.demoMode ? 'demo' : 'connected'}`;
  el('mode-toggle').textContent = state.demoMode ? 'Leave demo' : 'Enter demo';
}

function renderSetlists() {
  const select = el('setlist-select');
  select.innerHTML = state.setlists.length
    ? state.setlists.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.date)} · ${escapeHtml(item.title)}</option>`).join('')
    : '<option value="">No setlists</option>';
  select.value = activeSetlist()?.id ?? '';
  el('edit-setlist').disabled = !activeSetlist();
  el('delete-setlist').disabled = !activeSetlist();
  el('new-song').disabled = !activeSetlist();
}

function renderSongs() {
  const list = el('song-list');
  const setlist = activeSetlist();
  if (!setlist) {
    list.innerHTML = '<p class="muted-copy">Create a setlist to start adding songs.</p>';
    return;
  }
  if (!setlist.songs.length) {
    list.innerHTML = '<p class="muted-copy">This setlist has no songs yet.</p>';
    return;
  }
  list.innerHTML = setlist.songs.map((song, index) => `
    <article class="song-card ${song.id === state.selectedSongId ? 'selected' : ''}">
      <div class="song-main">
        <button class="song-select" data-action="select-song" data-id="${escapeHtml(song.id)}">${escapeHtml(song.name)}</button>
        <div class="song-tools">
          <button class="tool-button" data-action="up-song" data-id="${escapeHtml(song.id)}" aria-label="Move ${escapeHtml(song.name)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button class="tool-button" data-action="down-song" data-id="${escapeHtml(song.id)}" aria-label="Move ${escapeHtml(song.name)} down" ${index === setlist.songs.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="tool-button" data-action="edit-song" data-id="${escapeHtml(song.id)}" aria-label="Edit ${escapeHtml(song.name)}">⋯</button>
        </div>
      </div>
      <div class="song-roots">${song.roots.map((root, rootIndex) => `
        <button class="root-chip ${song.id === state.selectedSongId && state.selectedRootIndex === rootIndex ? 'active' : ''}"
          data-action="song-root" data-id="${escapeHtml(song.id)}" data-index="${rootIndex}">${escapeHtml(displayNote(root))}</button>`).join('')}
      </div>
    </article>`).join('');
}

function renderRoots() {
  const rootSelect = el('playing-root');
  rootSelect.innerHTML = NOTE_NAMES.map((note) => `<option value="${note}">${displayNote(note)}</option>`).join('');
  rootSelect.value = state.playingRoot;
  el('midi-channel').innerHTML = Array.from({ length: 16 }, (_, index) => `<option value="${index + 1}">${index + 1}</option>`).join('');
  el('midi-channel').value = String(state.channel);
  const song = selectedSong();
  el('selected-song-roots').innerHTML = song
    ? `<span>RECALL ROOT</span>${song.roots.map((root, index) => `<button class="root-chip ${state.selectedRootIndex === index ? 'active' : ''}" data-selected-root="${index}">${index + 1} · ${displayNote(root)}</button>`).join('')}`
    : '';
}

function renderPitchPads() {
  el('pitch-pads').innerHTML = PITCH_PAD_NOTES.map((note) => {
    const target = recallTarget(note, state.playingRoot);
    return `<button class="pitch-pad" data-note="${note}" aria-label="Recall ${displayNote(note)}, ${formatOffset(target.offset)} semitones, scene ${target.scene}${target.side}">
      <span class="note">${displayNote(note)}</span>
      <span class="offset">${formatOffset(target.offset)}</span>
      <span class="scene">Scene ${target.scene}${target.side}</span>
    </button>`;
  }).join('');
}

function renderEffects() {
  const slots = state.demoMode ? demoEffects : effectsSnapshot?.slots ?? Array.from({ length: 14 }, (_, index) => ({ number: index + 1, state: 'UNKNOWN', evidence: 'UNKNOWN' }));
  el('effect-slots').innerHTML = slots.map((slot) => {
    const stateLabel = slot.state === 'ON' ? 'ON' : slot.state === 'OFF' ? 'BYPASSED' : slot.state === 'EMPTY' ? 'EMPTY' : 'UNKNOWN';
    const className = slot.state.toLowerCase();
    const canToggle = slot.state === 'ON' || slot.state === 'OFF';
    return `<button class="effect-slot ${className}" data-slot="${slot.number}" ${canToggle ? '' : 'disabled'} aria-label="Effect slot ${slot.number}, ${escapeHtml(slot.name || stateLabel)}, ${stateLabel}">
      <span class="slot-number">SLOT ${String(slot.number).padStart(2, '0')}</span>
      <span class="slot-name">${escapeHtml(slot.name || (slot.state === 'UNKNOWN' ? 'Unread' : ''))}</span>
      <span class="slot-state">${stateLabel}${slot.evidence === 'LAST_KNOWN' ? ' · LAST KNOWN' : ''}</span>
    </button>`;
  }).join('');
}

function renderMidiOutputs() {
  const select = el('midi-output');
  const outputs = midiAccess ? [...midiAccess.outputs.values()] : [];
  const currentId = midiOutput?.id ?? '';
  select.innerHTML = outputs.length
    ? outputs.map((output) => `<option value="${escapeHtml(output.id)}">${escapeHtml(output.name || `MIDI output ${output.id}`)}</option>`).join('')
    : '<option value="">Not connected</option>';
  if (outputs.some((output) => output.id === currentId)) select.value = currentId;
  else if (outputs.length && !currentId) {
    midiOutput = outputs[0];
    select.value = midiOutput.id;
  }
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `Request failed with HTTP ${response.status}`);
  return value;
}

async function connectPrime() {
  try {
    state.host = normalizeHost(el('prime-host').value);
    state.demoMode = false;
    setNotice('Checking Prime Remote and reading the active rig…');
    render();
    primeConnection = await api('/api/prime/connect', { host: state.host });
    effectsSnapshot = null;
    setNotice(`Connected to ${primeConnection.deviceName}; active rig: ${primeConnection.rigName}.`, 'success');
    render();
  } catch (error) {
    primeConnection = null;
    setNotice(error.message, 'error');
    render();
  }
}

async function syncEffects() {
  try {
    state.host = normalizeHost(el('prime-host').value);
    state.demoMode = false;
    setNotice('Reading all 14 effect slots from the active rig…');
    render();
    effectsSnapshot = await api('/api/prime/effects', { host: state.host });
    primeConnection = effectsSnapshot;
    const confirmed = effectsSnapshot.slots.filter((slot) => slot.evidence === 'CONFIRMED').length;
    setNotice(`Read ${confirmed} confirmed slot states from ${effectsSnapshot.rigName}; unread slots remain marked unknown.`, 'success');
    render();
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

async function connectMidi() {
  try {
    if (!navigator.requestMIDIAccess) throw new Error('This browser does not provide Web MIDI. Try Chrome or Edge for MIDI controls; Prime reads and setlists still work here.');
    midiAccess = await navigator.requestMIDIAccess({ sysex: false });
    midiAccess.addEventListener('statechange', renderMidiOutputs);
    renderMidiOutputs();
    if (!midiAccess.outputs.size) throw new Error('No MIDI output was detected. Connect a MIDI interface and reload the output list.');
    midiOutput = midiAccess.outputs.get(el('midi-output').value) ?? [...midiAccess.outputs.values()][0];
    el('midi-output').value = midiOutput.id;
    setNotice(`MIDI output ready: ${midiOutput.name || 'unnamed device'}.`, 'success');
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

async function readPrimeState() {
  const live = await api('/api/prime/state', { host: state.host });
  primeConnection = live;
  return live;
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function activateScene(scene, side, rigId, sent) {
  let before = await readPrimeState();
  if (before.rigId !== rigId || (before.lastScene && before.lastScene.rigId !== rigId)) {
    return { status: 'NEEDS_CALIBRATION', sent, message: 'The active rig changed; stopped without claiming the target.' };
  }
  if (before.lastScene?.scene === scene && before.lastScene.side === side) return { status: 'CONFIRMED', sent };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await api('/api/prime/state', { host: state.host }).then((current) => current.rigId !== rigId).catch(() => true)) {
      return { status: 'DISCONNECTED', sent, message: 'Connection changed during recall.' };
    }
    if (!midiOutput) return { status: 'DISCONNECTED', sent, message: 'MIDI output is no longer connected.' };
    const statusByte = 0xb0 + Number(state.channel) - 1;
    midiOutput.send([statusByte, 20 + scene, 127]);
    sent += 1;
    let observed = null;
    let changedPosition = null;
    for (let poll = 0; poll < 5; poll++) {
      await wait(100);
      try {
        observed = await readPrimeState();
      } catch {
        return { status: 'DISCONNECTED', sent, message: 'Prime readback was lost during recall.' };
      }
      if (observed.rigId !== rigId) return { status: 'DISCONNECTED', sent, message: 'Active rig changed during recall.' };
      const position = observed.lastScene;
      if (position?.rigId === rigId && (position.scene !== before.lastScene?.scene || position.side !== before.lastScene?.side)) {
        if (position.scene === scene && position.side === side) return { status: 'CONFIRMED', sent };
        if (position.scene !== scene) return { status: 'NEEDS_CALIBRATION', sent, message: 'Unexpected scene feedback; stopped before another activation.' };
        changedPosition = position;
        break;
      }
    }
    const position = observed?.lastScene;
    if (!changedPosition) {
      return { status: 'SENT', sent, message: 'MIDI was sent, but Prime did not confirm the scene state.' };
    }
    if (position.scene !== scene) return { status: 'NEEDS_CALIBRATION', sent, message: 'Unexpected scene feedback; stopped.' };
    before = observed;
  }
  return { status: 'NEEDS_CALIBRATION', sent, message: 'Scene state could not be confirmed after two activations.' };
}

async function recall(note) {
  const target = recallTarget(note, state.playingRoot);
  if (state.demoMode) {
    setNotice(`DEMO · ${displayNote(note)} would recall Scene ${target.scene}${target.side} (${formatOffset(target.offset)} semitones). No pedal command was sent.`);
    return;
  }
  if (!midiOutput) return setNotice('Connect a MIDI output before live recall.', 'error');
  if (!primeConnection) return setNotice('Connect the Prime API first so scene feedback can confirm recall.', 'error');
  let sent = 0;
  try {
    setNotice(`Recalling ${displayNote(note)} · reading current scene state…`);
    const initial = await readPrimeState();
    if (!initial.lastScene) throw new Error('Prime did not report a stable scene position; no MIDI command was sent.');
    const rigId = initial.rigId;
    if (target.scene !== 3 || target.side !== 'B') {
      const neutral = await activateScene(3, 'B', rigId, sent);
      sent = neutral.sent;
      if (neutral.status !== 'CONFIRMED') {
        setNotice(neutral.message || 'Could not confirm neutral G; stopped before the target scene.', neutral.status === 'SENT' ? '' : 'error');
        return;
      }
    }
    const result = await activateScene(target.scene, target.side, rigId, sent);
    const message = result.status === 'CONFIRMED'
      ? `${displayNote(note)} confirmed · Scene ${target.scene}${target.side}.`
      : result.message || 'Target state was not confirmed.';
    setNotice(message, result.status === 'CONFIRMED' ? 'success' : result.status === 'SENT' ? '' : 'error');
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

function selectSong(song, rootIndex = 0) {
  state.selectedSongId = song.id;
  state.selectedRootIndex = rootIndex;
  render();
  void recall(song.roots[rootIndex]);
}

function openSetlistDialog(setlist = null) {
  setlistEditId = setlist?.id ?? null;
  el('setlist-dialog-title').textContent = setlist ? 'Edit setlist' : 'New setlist';
  el('setlist-date').value = setlist?.date ?? new Date().toISOString().slice(0, 10);
  el('setlist-title').value = setlist?.title ?? '';
  el('setlist-dialog').showModal();
}

function openSongDialog(song = null) {
  if (!activeSetlist()) return;
  songEditId = song?.id ?? null;
  el('song-dialog-title').textContent = song ? 'Edit song' : 'Add song';
  el('song-name').value = song?.name ?? '';
  el('song-roots').value = song?.roots.join(', ') ?? '';
  el('song-dialog').showModal();
}

function parseRoots(value) {
  const roots = value.split(/[>,\s]+/).map((item) => item.trim().replace('♯', '#')).filter(Boolean);
  if (roots.length < 1 || roots.length > 3 || roots.some((note) => !NOTE_NAMES.includes(note))) {
    throw new Error('Enter one to three roots using C, C#, D, D#, E, F, F#, G, G#, A, A#, or B.');
  }
  return roots;
}

function renderPreview(element, preview, kind) {
  const title = kind === 'overwrite' ? 'Overwrite preview' : 'Restore preview';
  const lines = preview.changes.map((change) => kind === 'overwrite'
    ? `<li>Switch ${change.scene} · ${escapeHtml(change.label)}: A ${escapeHtml(change.stateA)} · B ${escapeHtml(change.stateB)}</li>`
    : `<li>Switch ${change.scene}: ${escapeHtml(change.label || 'restore original state')}</li>`).join('');
  const mapping = kind === 'overwrite' && preview.pitchSlots
    ? `<p>Drop Tune slot ${preview.pitchSlots.dropTuneSlot} · Up Tune slot ${preview.pitchSlots.upTuneSlot} · playing root ${escapeHtml(displayNote(preview.playingRoot))}</p>`
    : '';
  element.innerHTML = `<h4>${title} · ${escapeHtml(preview.rig.name)} · firmware ${escapeHtml(preview.rig.firmware || 'unknown')}</h4>
    ${mapping}<p>${escapeHtml(preview.message)}<br>Backup: <code>${escapeHtml(preview.backupId)}</code></p>
    <ul>${lines}<li>Switches 7 and 8: preserved</li></ul>
    <button class="primary-button" data-apply-operation="${escapeHtml(preview.operationId)}">${kind === 'overwrite' ? 'Apply and save these six switches' : 'Restore six original switches'}</button>`;
  element.hidden = false;
}

async function refreshBackups() {
  try {
    const result = await api('/api/backups');
    backupRows = result.backups;
    const select = el('backup-select');
    select.innerHTML = backupRows.length
      ? backupRows.map((backup) => `<option value="${escapeHtml(backup.id)}">${escapeHtml(backup.createdAt.slice(0, 16).replace('T', ' '))} · ${escapeHtml(backup.rigName)} · ${escapeHtml(backup.firmware)}</option>`).join('')
      : '<option value="">No backups yet</option>';
    const pending = el('pending-operations');
    pending.hidden = !result.pending.length;
    pending.textContent = result.pending.length
      ? `Pending reviewed operations: ${result.pending.map((item) => `${item.kind} ${item.id} (${item.status}, ${item.progress.length}/6 writes)`).join('; ')}. The backup is retained.`
      : '';
  } catch {
    // The UI still works in demo mode if the local bridge is offline.
  }
}

async function prepareOverwrite() {
  try {
    state.host = normalizeHost(el('prime-host').value);
    setNotice('Reading the rig and creating a durable backup for review…');
    const preview = await api('/api/overwrite/prepare', {
      host: state.host,
      playingRoot: state.playingRoot,
    });
    overwritePreview = preview;
    renderPreview(el('overwrite-preview'), preview, 'overwrite');
    setNotice(preview.message, 'success');
    await refreshBackups();
  } catch (error) {
    overwritePreview = null;
    el('overwrite-preview').hidden = true;
    setNotice(error.message, 'error');
  }
}

async function prepareRestore() {
  try {
    state.host = normalizeHost(el('prime-host').value);
    const backupId = el('backup-select').value;
    if (!backupId) throw new Error('Choose a saved backup first.');
    setNotice('Checking backup rig, firmware, and current scene preview…');
    restorePreview = await api('/api/restore/prepare', { host: state.host, backupId });
    renderPreview(el('restore-preview'), restorePreview, 'restore');
    setNotice(restorePreview.message, 'success');
  } catch (error) {
    restorePreview = null;
    el('restore-preview').hidden = true;
    setNotice(error.message, 'error');
  }
}

async function applyReviewedOperation(operationId, kind) {
  const preview = kind === 'overwrite' ? overwritePreview : restorePreview;
  if (!preview || preview.operationId !== operationId) return setNotice('The review is no longer current. Prepare a new preview.', 'error');
  const action = kind === 'overwrite' ? 'write and save pitch assignments on switches 1–6' : 'restore the backed-up assignments on switches 1–6';
  if (!window.confirm(`Confirm: ${action} on ${preview.rig.name}? Switches 7 and 8 are preserved. Backup ${preview.backupId} remains available.`)) return;
  try {
    setNotice('Applying the reviewed operation and verifying each switch…');
    const result = await api('/api/operations/apply', { host: state.host, operationId, confirm: operationId });
    setNotice(result.message, 'success');
    overwritePreview = null;
    restorePreview = null;
    el('overwrite-preview').hidden = true;
    el('restore-preview').hidden = true;
    await refreshBackups();
    await syncEffects();
  } catch (error) {
    setNotice(error.message, 'error');
    await refreshBackups();
  }
}

el('setlist-select').addEventListener('change', () => {
  state.selectedSetlistId = el('setlist-select').value || null;
  state.selectedSongId = null;
  state.selectedRootIndex = 0;
  render();
});
el('new-setlist').addEventListener('click', () => openSetlistDialog());
el('edit-setlist').addEventListener('click', () => activeSetlist() && openSetlistDialog(activeSetlist()));
el('delete-setlist').addEventListener('click', () => {
  const setlist = activeSetlist();
  if (!setlist || !window.confirm(`Delete “${setlist.title}” and its ${setlist.songs.length} song entries?`)) return;
  state.setlists = state.setlists.filter((item) => item.id !== setlist.id);
  state.selectedSetlistId = state.setlists[0]?.id ?? null;
  state.selectedSongId = null;
  render();
});
el('setlist-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const title = el('setlist-title').value.trim();
  const date = el('setlist-date').value;
  if (!title || !date) return;
  if (setlistEditId) {
    const current = state.setlists.find((item) => item.id === setlistEditId);
    if (current) Object.assign(current, { title, date });
  } else {
    const item = { id: uuid(), date, title, songs: [] };
    state.setlists.push(item);
    state.selectedSetlistId = item.id;
  }
  state.selectedSongId = null;
  el('setlist-dialog').close();
  render();
});
el('new-song').addEventListener('click', () => openSongDialog());
el('song-form').addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    const name = el('song-name').value.trim();
    const roots = parseRoots(el('song-roots').value);
    if (!name) throw new Error('Song name cannot be blank.');
    const setlist = activeSetlist();
    if (!setlist) throw new Error('Create a setlist first.');
    if (songEditId) {
      const song = setlist.songs.find((item) => item.id === songEditId);
      if (song) Object.assign(song, { name, roots });
    } else {
      const song = { id: uuid(), name, roots };
      setlist.songs.push(song);
      state.selectedSongId = song.id;
      state.selectedRootIndex = 0;
    }
    el('song-dialog').close();
    render();
  } catch (error) {
    setNotice(error.message, 'error');
  }
});

el('song-list').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const setlist = activeSetlist();
  const song = setlist?.songs.find((item) => item.id === button.dataset.id);
  if (!song) return;
  if (button.dataset.action === 'select-song') return selectSong(song, 0);
  if (button.dataset.action === 'song-root') return selectSong(song, Number(button.dataset.index));
  if (button.dataset.action === 'edit-song') return openSongDialog(song);
  if (button.dataset.action === 'up-song' || button.dataset.action === 'down-song') {
    const from = setlist.songs.indexOf(song);
    const to = Math.max(0, Math.min(setlist.songs.length - 1, from + (button.dataset.action === 'up-song' ? -1 : 1)));
    if (from !== to) setlist.songs.splice(to, 0, setlist.songs.splice(from, 1)[0]);
    render();
  }
});
el('selected-song-roots').addEventListener('click', (event) => {
  const button = event.target.closest('[data-selected-root]');
  const song = selectedSong();
  if (button && song) selectSong(song, Number(button.dataset.selectedRoot));
});
el('pitch-pads').addEventListener('click', (event) => {
  const button = event.target.closest('[data-note]');
  if (button) void recall(button.dataset.note);
});
el('playing-root').addEventListener('change', () => {
  state.playingRoot = el('playing-root').value;
  render();
});
el('midi-channel').addEventListener('change', () => {
  state.channel = Number(el('midi-channel').value);
  save();
});
el('midi-output').addEventListener('change', () => {
  midiOutput = midiAccess?.outputs.get(el('midi-output').value) ?? null;
});
el('connect-prime').addEventListener('click', () => void connectPrime());
el('connect-midi').addEventListener('click', () => void connectMidi());
el('sync-effects').addEventListener('click', () => void syncEffects());
el('open-editor').addEventListener('click', () => {
  try {
    const host = normalizeHost(el('prime-host').value);
    state.host = host;
    save();
    window.open(`http://${host}`, '_blank', 'noopener,noreferrer');
  } catch (error) {
    setNotice(error.message, 'error');
  }
});
el('mode-toggle').addEventListener('click', () => {
  state.demoMode = !state.demoMode;
  primeConnection = null;
  effectsSnapshot = null;
  render();
  setNotice(state.demoMode ? 'Demo mode is active. No pedal commands will be sent.' : 'Live mode selected. Connect the Prime and a MIDI output.');
});
el('effect-slots').addEventListener('click', (event) => {
  const button = event.target.closest('[data-slot]');
  if (!button) return;
  const slot = Number(button.dataset.slot);
  if (state.demoMode) {
    const effect = demoEffects[slot - 1];
    effect.state = effect.state === 'ON' ? 'OFF' : 'ON';
    renderEffects();
    return setNotice(`DEMO · slot ${slot} toggled locally. No MIDI command was sent.`);
  }
  const effect = effectsSnapshot?.slots.find((item) => item.number === slot);
  if (!effect || effect.evidence !== 'CONFIRMED' || !['ON', 'OFF'].includes(effect.state)) return setNotice('Sync a confirmed populated slot before toggling it.', 'error');
  if (!midiOutput) return setNotice('Connect a MIDI output before toggling effects.', 'error');
  try {
    midiOutput.send([0xb0 + Number(state.channel) - 1, 74 + slot, 127]);
    effectsSnapshot.slots[slot - 1] = { ...effect, state: 'UNKNOWN', evidence: 'UNKNOWN' };
    renderEffects();
    setNotice(`Toggle sent to slot ${slot}. Sync effects to confirm its new state.`);
  } catch (error) {
    setNotice(`MIDI send failed: ${error.message}`, 'error');
  }
});
el('prepare-overwrite').addEventListener('click', () => void prepareOverwrite());
el('prepare-restore').addEventListener('click', () => void prepareRestore());
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-apply-operation]');
  if (!button) return;
  const kind = button.closest('#overwrite-preview') ? 'overwrite' : 'restore';
  void applyReviewedOperation(button.dataset.applyOperation, kind);
});

render();
void refreshBackups();
