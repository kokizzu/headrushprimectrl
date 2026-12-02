import { effectActionFor, isPrimeHostUnreachable, NOTE_NAMES, PITCH_PAD_NOTES, normalizeHost, primeHostCandidates, recallTarget } from '/prime-api.mjs';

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
  selectedTargetNote: null,
  playingRoot: 'G',
  host: 'headrushprime.local',
  demoMode: false,
});

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.setlists)) return { ...demoState(), ...saved, demoMode: false };
  } catch { /* Restore the starter setlist if browser storage is unavailable. */ }
  return demoState();
}

const state = loadState();
let primeConnection = null;
let effectsSnapshot = null;
let scenesSnapshot = null;
const busyEffects = new Set();
const busyFootswitches = new Set();
let overwritePreview = null;
let restorePreview = null;
let backupRows = [];
let restorePreviewVersion = 0;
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
  renderFootswitches();
  el('prime-host').value = state.host;
  el('device-title').textContent = primeConnection?.rigName || (state.demoMode ? 'Demo pedal · no device connected' : 'Connect to your Prime');
  el('device-detail').textContent = primeConnection
    ? `${primeConnection.deviceName} · firmware ${primeConnection.firmware || 'unknown'} · rig ${primeConnection.rigName}`
    : 'The Prime and this PC must be on the same Wi-Fi.';
  el('device-badge').textContent = primeConnection ? 'PRIME CONNECTED' : 'PRIME OFFLINE';
  el('device-badge').className = `badge ${primeConnection ? 'connected' : 'muted'}`;
  el('effects-rig').textContent = effectsSnapshot?.rigName ?? (state.demoMode ? 'Demo rig' : 'Not synced');
}

function renderMode() {
  el('mode-badge').textContent = state.demoMode ? 'DEMO' : 'LIVE';
  el('mode-badge').className = `badge ${state.demoMode ? 'demo' : 'connected'}`;
  el('mode-toggle').textContent = state.demoMode ? 'Go live' : 'Demo mode';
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
  rootSelect.classList.toggle('has-selection', Boolean(state.playingRoot));
  const song = selectedSong();
  el('selected-song-roots').innerHTML = song
    ? `<span>RECALL ROOT</span>${song.roots.map((root, index) => `<button class="root-chip ${state.selectedRootIndex === index ? 'active' : ''}" data-selected-root="${index}">${index + 1} · ${displayNote(root)}</button>`).join('')}`
    : '';
}

function renderPitchPads() {
  const selectedTargetNote = state.selectedTargetNote ?? selectedSong()?.roots[state.selectedRootIndex];
  el('pitch-pads').innerHTML = PITCH_PAD_NOTES.map((note) => {
    const target = recallTarget(note, state.playingRoot);
    const selectedTarget = note === selectedTargetNote;
    const playingRoot = note === state.playingRoot;
    const classes = ['pitch-pad', selectedTarget ? 'selected-target' : '', playingRoot ? 'playing-root' : ''].filter(Boolean).join(' ');
    const indicators = [selectedTarget ? 'selected target key' : '', playingRoot ? 'playing root' : ''].filter(Boolean).join(', ');
    return `<button class="${classes}" data-note="${note}" aria-pressed="${selectedTarget}" aria-label="Recall ${displayNote(note)}${indicators ? `, ${indicators}` : ''}, ${formatOffset(target.offset)} semitones, scene ${target.scene}${target.side}">
      <span class="note">${displayNote(note)}</span>
      <span class="offset">${formatOffset(target.offset)}</span>
      <span class="scene">Switch ${target.switchNumber} · ${target.side}</span>
    </button>`;
  }).join('');
}

function renderEffects() {
  const slots = state.demoMode ? demoEffects : effectsSnapshot?.slots ?? Array.from({ length: 14 }, (_, index) => ({ number: index + 1, state: 'UNKNOWN', evidence: 'UNKNOWN' }));
  el('effect-slots').innerHTML = slots.map((slot) => {
    const stateLabel = slot.state === 'ON' ? 'ON' : slot.state === 'OFF' ? 'BYPASSED' : slot.state === 'EMPTY' ? 'EMPTY' : 'UNKNOWN';
    const className = slot.state.toLowerCase();
    const canToggle = (slot.state === 'ON' || slot.state === 'OFF') && !busyEffects.has(slot.number);
    return `<button class="effect-slot ${className}" data-slot="${slot.number}" ${canToggle ? '' : 'disabled'} aria-pressed="${slot.state === 'ON'}" aria-label="Set effect slot ${slot.number}, ${escapeHtml(slot.name || stateLabel)}, ${stateLabel}">
      <span class="slot-number">SLOT ${String(slot.number).padStart(2, '0')}</span>
      <span class="slot-name">${escapeHtml(slot.name || (slot.state === 'UNKNOWN' ? 'Unread' : ''))}</span>
      <span class="slot-state">${busyEffects.has(slot.number) ? 'UPDATING…' : stateLabel}${slot.evidence === 'LAST_KNOWN' ? ' · LAST KNOWN' : ''}</span>
    </button>`;
  }).join('');
}

function renderFootswitches() {
  const demoNames = { 1: 'D/D#', 2: 'E/F', 3: 'F#/G', 4: 'Acoust Sim', 5: 'G#/A', 6: 'A#/B', 7: 'C/C#', 8: 'D1 Dist' };
  el('footswitch-grid').innerHTML = Array.from({ length: 8 }, (_, index) => {
    const number = index + 1;
    const configuration = scenesSnapshot?.switches?.[number];
    const isDemo = state.demoMode;
    const isScene = isDemo ? ![4, 8].includes(number) : configuration?.mode === 2;
    const moduleName = isDemo ? demoNames[number] : (isScene ? configuration?.userLabel || configuration?.module : configuration?.module) || 'Unassigned';
    const effect = effectsSnapshot?.slots?.find((slot) => slot.name?.toLowerCase() === moduleName.toLowerCase());
    const isToggle = isDemo ? !isScene : configuration?.mode === 0;
    const effectAction = isToggle && effect?.evidence === 'CONFIRMED' ? effectActionFor(effect.state) : null;
    const canControl = isDemo || (isScene && !busyFootswitches.has(number)) || (isToggle && effectAction && !busyFootswitches.has(number));
    const action = busyFootswitches.has(number) ? 'Checking…' : isDemo ? (isScene ? 'Press scene' : 'Toggle effect') : isScene ? 'Press scene' : effectAction?.label || (configuration?.mode === 1 ? 'Hold mode' : 'Unavailable');
    const targetClass = effectAction ? ` effect-target-${effectAction.tone}` : '';
    const targetState = effectAction?.desiredState || '';
    const effectHint = effectAction ? `, press to turn ${effectAction.desiredState.toLowerCase()}` : '';
    return `<button class="footswitch-button ${isScene ? 'scene-switch' : 'effect-switch'}${targetClass}" data-foot-switch="${number}" data-effect-state="${targetState}" ${canControl ? '' : 'disabled'} aria-label="${isDemo ? 'Demo ' : ''}press footswitch ${number}, ${escapeHtml(moduleName)}${effectHint}">
      <span class="footswitch-number">${number}</span><span class="footswitch-name">${escapeHtml(moduleName)}</span><span class="footswitch-action">${escapeHtml(action)}</span>
    </button>`;
  }).join('');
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

async function connectPrime({ automatic = false } = {}) {
  try {
    const requestedHost = normalizeHost(el('prime-host').value);
    state.demoMode = false;
    setNotice(automatic ? 'Trying to connect to Prime over Wi-Fi…' : 'Connecting to Prime and reading the active rig…');
    render();
    const candidates = primeHostCandidates(requestedHost);
    let connectedHost = null;
    let connectionError = null;
    for (const candidate of candidates) {
      try {
        primeConnection = await api('/api/prime/connect', { host: candidate });
        connectedHost = candidate;
        break;
      } catch (error) {
        connectionError = error;
        if (candidate === candidates.at(-1) || !isPrimeHostUnreachable(error)) throw error;
      }
    }
    if (!primeConnection || !connectedHost) throw connectionError || new Error('Prime connection failed');
    state.host = connectedHost;
    const [effectsResult, scenesResult] = await Promise.allSettled([
      api('/api/prime/effects', { host: state.host }),
      api('/api/prime/scenes', { host: state.host }),
    ]);
    effectsSnapshot = effectsResult.status === 'fulfilled' ? effectsResult.value : null;
    scenesSnapshot = scenesResult.status === 'fulfilled' ? scenesResult.value : null;
    const unread = [
      effectsResult.status === 'rejected' ? `effects: ${effectsResult.reason.message}` : '',
      scenesResult.status === 'rejected' ? `switches: ${scenesResult.reason.message}` : '',
    ].filter(Boolean);
    const fallbackNotice = connectedHost === requestedHost ? '' : ` ${requestedHost} did not resolve; using ${connectedHost}.`;
    setNotice(`Connected to ${primeConnection.deviceName}; active rig: ${primeConnection.rigName}.${fallbackNotice}${unread.length ? ` Could not read ${unread.join('; ')}.` : ''}`, unread.length ? 'error' : 'success');
    render();
  } catch (error) {
    primeConnection = null;
    effectsSnapshot = null;
    scenesSnapshot = null;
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

async function recall(note) {
  state.selectedTargetNote = note;
  save();
  renderPitchPads();
  const target = recallTarget(note, state.playingRoot);
  if (state.demoMode) {
    setNotice(`DEMO · ${displayNote(note)} would recall switch ${target.switchNumber} state ${target.side} (${formatOffset(target.offset)} semitones). No pedal command was sent.`);
    return;
  }
  try {
    if (!primeConnection) throw new Error('Connect to Prime over Wi-Fi before recalling a live pitch scene.');
    setNotice(`Requesting ${displayNote(note)} on switch ${target.switchNumber} state ${target.side}…`);
    const result = await api('/api/prime/scene/activate', {
      host: state.host,
      switchNumber: target.switchNumber,
      side: target.side,
      expectedRigId: primeConnection.rigId,
    });
    if (result.confirmed) setNotice(`${displayNote(note)} confirmed · switch ${target.switchNumber} state ${target.side}.`, 'success');
    else setNotice(result.message || `${displayNote(note)} was selected, but scene activation is unconfirmed.`, 'error');
    scenesSnapshot = await api('/api/prime/scenes', { host: state.host });
    render();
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
  el('song-roots').value = song?.roots.join(' ') ?? '';
  el('delete-song').hidden = !song;
  el('song-dialog').showModal();
}

function deleteEditedSong() {
  const setlist = activeSetlist();
  const song = setlist?.songs.find((item) => item.id === songEditId);
  if (!setlist || !song) return;
  if (!window.confirm(`Delete “${song.name}” from “${setlist.title}”? This cannot be undone. Unsaved edits will be discarded.`)) return;
  setlist.songs = setlist.songs.filter((item) => item.id !== song.id);
  if (state.selectedSongId === song.id) {
    state.selectedSongId = null;
    state.selectedRootIndex = 0;
    state.selectedTargetNote = null;
  }
  songEditId = null;
  el('song-dialog').close();
  render();
  setNotice(`Deleted “${song.name}”.`, 'success');
}

function normalizeRootEntry(value) {
  return value.replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').replace(/^\s+/, '');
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
    ? `<li>Switch ${change.scene} · ${escapeHtml(change.label)}${change.assignment ? `: ${escapeHtml(change.assignment)}` : `: A ${escapeHtml(change.stateA)} · B ${escapeHtml(change.stateB)}`}</li>`
    : `<li>Switch ${change.scene}: ${escapeHtml(change.label || 'restore original state')}</li>`).join('');
  const mapping = kind === 'overwrite' && preview.pitchSlots
    ? `<p>Pitch switches ${escapeHtml((preview.switchNumbers || []).filter((number) => ![4, 8].includes(number)).join(', '))} · Drop Tune slot ${preview.pitchSlots.dropTuneSlot} · Up Tune slot ${preview.pitchSlots.upTuneSlot} · playing root ${escapeHtml(displayNote(preview.playingRoot))}</p><p>Switch 4 → ${escapeHtml(preview.effectTargets.acousticSim.name)} · switch 8 → ${escapeHtml(preview.effectTargets.firstDistortion.name)}. A green · B lime.</p>`
    : '';
  const preserved = (preview.preservedSwitches || []).length
    ? `<li>Unchanged switches: ${preview.preservedSwitches.join(', ')}</li>`
    : '';
  const count = preview.switchNumbers?.length ?? preview.changes.length;
  element.innerHTML = `<h4>${title} · ${escapeHtml(preview.rig.name)} · firmware ${escapeHtml(preview.rig.firmware || 'unknown')}</h4>
    ${mapping}<p>${escapeHtml(preview.message)}<br>Backup: <code>${escapeHtml(preview.backupId)}</code></p>
    <ul>${lines}${preserved}</ul>
    <button class="primary-button" data-apply-operation="${escapeHtml(preview.operationId)}">${kind === 'overwrite' ? `Apply ${count} reviewed switch changes` : `Restore ${count} changed switches`}</button>`;
  element.hidden = false;
}

function summarizeOperationError(error) {
  const message = String(error ?? '');
  const detailsAt = message.search(/\s+expected\s+\{/i);
  const summary = detailsAt >= 0
    ? `${message.slice(0, detailsAt)} · full readback details are retained`
    : message;
  return summary.length > 240 ? `${summary.slice(0, 237)}…` : summary;
}

async function refreshBackups() {
  try {
    const result = await api('/api/backups');
    backupRows = result.backups;
    const select = el('backup-select');
    const previousSelection = select.value;
    select.innerHTML = backupRows.length
      ? backupRows.map((backup) => `<option value="${escapeHtml(backup.id)}">${escapeHtml(backup.createdAt.slice(0, 16).replace('T', ' '))} · ${escapeHtml(backup.rigName)} · ${escapeHtml(backup.firmware)}</option>`).join('')
      : '<option value="">No backups yet</option>';
    select.value = backupRows.some((backup) => backup.id === previousSelection) ? previousSelection : (backupRows[0]?.id ?? '');
    refreshDeleteBackupControl();
    const attention = result.pending.filter((item) => item.status !== 'prepared' || item.progress.length > 0);
    const pending = el('pending-operations');
    pending.hidden = !attention.length;
    pending.innerHTML = attention.length
      ? `<strong>Reviewed operations needing attention</strong>${attention.map((item) => `<div class="pending-operation"><span${item.error ? ` title="${escapeHtml(item.error)}"` : ''}>${escapeHtml(item.kind)} · ${escapeHtml(item.status)} · verified switches ${escapeHtml(item.progress.join(', ') || 'none')}${item.error ? ` · ${escapeHtml(summarizeOperationError(item.error))}` : ''}</span><button class="small-button" data-resume-operation="${escapeHtml(item.id)}">Resume safely</button></div>`).join('')}<p>Resume rechecks every switch first. It writes only switches still matching the saved before-state; unknown states stop and keep the backup.</p>`
      : '';
    if (select.value && previousSelection !== select.value) await prepareRestore();
    if (!select.value) {
      restorePreviewVersion++;
      restorePreview = null;
      el('restore-preview').hidden = true;
    }
  } catch {
    // The UI still works in demo mode if the local bridge is offline.
  }
}

function refreshDeleteBackupControl() {
  const selected = backupRows.find((backup) => backup.id === el('backup-select').value);
  const button = el('delete-backup');
  const note = el('delete-backup-note');
  button.disabled = !selected?.canDelete;
  button.title = !selected?.canDelete
    ? 'An applying or interrupted operation still needs this recovery backup'
    : selected.hasPartialOperation
      ? 'Deleting this backup also removes partial operation recovery data'
      : '';
  note.textContent = !selected?.canDelete
    ? 'Protected while an operation is applying or interrupted. Resume or resolve it before deleting this backup.'
    : selected.hasPartialOperation
      ? 'This backup is the recovery point for a partial operation. Deleting it removes the saved snapshot and operation progress.'
      : '';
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
  const requestVersion = ++restorePreviewVersion;
  try {
    state.host = normalizeHost(el('prime-host').value);
    const backupId = el('backup-select').value;
    if (!backupId) {
      restorePreview = null;
      el('restore-preview').hidden = true;
      return;
    }
    setNotice('Reviewing the selected backup against the current rig…');
    const preview = await api('/api/restore/prepare', { host: state.host, backupId });
    if (requestVersion !== restorePreviewVersion || el('backup-select').value !== backupId) return;
    restorePreview = preview;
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
  const action = kind === 'overwrite' ? 'apply the pitch and effect switch assignments' : 'restore the selected saved switch assignments';
  if (!window.confirm(`Confirm: ${action} on ${preview.rig.name}? Switches ${preview.switchNumbers.join(', ') || 'none'} will be written. Backup ${preview.backupId} remains available.`)) return;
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

async function deleteSelectedBackup() {
  const backupId = el('backup-select').value;
  const backup = backupRows.find((item) => item.id === backupId);
  if (!backup) return setNotice('Choose a saved backup first.', 'error');
  if (!backup.canDelete) return setNotice('This backup is retained for an applying or interrupted operation.', 'error');
  const partialWarning = backup.hasPartialOperation
    ? '\n\nThis backup is the recovery point for a partial operation. Deleting it permanently removes the saved snapshot and operation progress.'
    : '';
  if (!window.confirm(`Delete backup ${backup.createdAt.slice(0, 16).replace('T', ' ')} for ${backup.rigName}? Linked operation records will also be removed.${partialWarning}`)) return;
  try {
    const result = await api('/api/backups/delete', { backupId, confirm: backupId });
    if (!result.deleted) throw new Error(result.reason || 'Backup could not be deleted');
    overwritePreview = null;
    restorePreview = null;
    el('overwrite-preview').hidden = true;
    el('restore-preview').hidden = true;
    setNotice('Backup and its completed operation records were deleted.', 'success');
    await refreshBackups();
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

async function resumeReviewedOperation(operationId) {
  if (!window.confirm(`Resume operation ${operationId}? Prime will be read back first. Only exact reviewed states will be continued; unexpected states stop without another write. The backup is retained.`)) return;
  try {
    setNotice('Checking the live rig against the saved operation before continuing…');
    const result = await api('/api/operations/apply', { host: state.host, operationId, confirm: operationId });
    setNotice(result.message, 'success');
    overwritePreview = null;
    restorePreview = null;
    el('overwrite-preview').hidden = true;
    el('restore-preview').hidden = true;
    await refreshBackups();
    await syncEffects();
    scenesSnapshot = await api('/api/prime/scenes', { host: state.host });
    render();
  } catch (error) {
    setNotice(error.message, 'error');
    await refreshBackups();
  }
}

async function setEffectFromBrowser(slotNumber, desiredState, { footswitchNumber = null } = {}) {
  if (state.demoMode) {
    const slot = demoEffects[slotNumber - 1];
    if (slot && ['ON', 'OFF'].includes(slot.state)) {
      slot.state = desiredState;
      renderEffects();
    }
    return setNotice(`DEMO · slot ${slotNumber} set ${desiredState}; no pedal command was sent.`);
  }
  if (!primeConnection) return setNotice('Connect Prime over Wi-Fi before changing an effect.', 'error');
  busyEffects.add(slotNumber);
  if (footswitchNumber !== null) busyFootswitches.add(footswitchNumber);
  render();
  try {
    const result = await api('/api/prime/effects/set', {
      host: state.host,
      rigId: primeConnection.rigId,
      slot: slotNumber,
      state: desiredState,
    });
    effectsSnapshot = result.snapshot;
    primeConnection = result.snapshot;
    const stateName = desiredState === 'ON' ? 'on' : 'bypassed';
    const stateVerb = result.changed === false ? 'was already' : 'is now';
    setNotice(`${result.slot.name} ${stateVerb} ${stateName} · Prime readback confirmed it.`, 'success');
  } catch (error) {
    try { effectsSnapshot = await api('/api/prime/effects', { host: state.host }); } catch { /* Keep the last known state visible. */ }
    setNotice(error.message, 'error');
  } finally {
    busyEffects.delete(slotNumber);
    if (footswitchNumber !== null) busyFootswitches.delete(footswitchNumber);
    render();
  }
}

async function pressFootswitch(number, displayedEffectTarget = null) {
  if (state.demoMode) return setNotice(`DEMO · footswitch ${number} would be pressed. No pedal command was sent.`);
  const configuration = scenesSnapshot?.switches?.[number];
  if (!configuration || !primeConnection) return setNotice('Connect and sync the Prime switches before pressing a switch.', 'error');
  if (configuration.mode !== 2) {
    if (configuration.mode !== 0) return setNotice(`Switch ${number} is in hold mode. The browser will not emulate a hold with an unverified command.`, 'error');
    const effect = effectsSnapshot?.slots?.find((slot) => slot.name?.toLowerCase() === configuration.module.toLowerCase());
    if (!effect || effect.evidence !== 'CONFIRMED' || !['ON', 'OFF'].includes(effect.state)) {
      return setNotice(`Switch ${number} is assigned to ${configuration.module || 'an effect'}, but its current effect state is not confirmed.`, 'error');
    }
    if (!['ON', 'OFF'].includes(displayedEffectTarget)) {
      return setNotice(`Switch ${number} has no confirmed ON/OFF action. Sync effects before changing it.`, 'error');
    }
    return setEffectFromBrowser(effect.number, displayedEffectTarget, { footswitchNumber: number });
  }

  busyFootswitches.add(number);
  render();
  try {
    const result = await api('/api/prime/footswitch/press', {
      host: state.host,
      rigId: primeConnection.rigId,
      switchNumber: number,
    });
    if (result.confirmed) setNotice(`Prime confirmed switch ${number} state ${result.side}.`, 'success');
    else setNotice(result.message || `Switch ${number} press is unconfirmed; no retry was sent.`, 'error');
    scenesSnapshot = await api('/api/prime/scenes', { host: state.host });
  } catch (error) {
    setNotice(error.message, 'error');
  } finally {
    busyFootswitches.delete(number);
    render();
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
el('delete-song').addEventListener('click', deleteEditedSong);
el('song-roots').addEventListener('input', (event) => {
  const input = event.currentTarget;
  const original = input.value;
  const cursor = input.selectionStart ?? original.length;
  const normalized = normalizeRootEntry(original);
  if (normalized === original) return;
  const nextCursor = normalizeRootEntry(original.slice(0, cursor)).length;
  input.value = normalized;
  input.setSelectionRange(nextCursor, nextCursor);
});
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
      if (song) {
        Object.assign(song, { name, roots });
        if (song.id === state.selectedSongId) {
          state.selectedRootIndex = Math.min(state.selectedRootIndex, roots.length - 1);
          state.selectedTargetNote = roots[state.selectedRootIndex];
        }
      }
    } else {
      const song = { id: uuid(), name, roots };
      setlist.songs.push(song);
      state.selectedSongId = song.id;
      state.selectedRootIndex = 0;
      state.selectedTargetNote = roots[0];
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
el('connect-prime').addEventListener('click', () => void connectPrime());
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
  scenesSnapshot = null;
  render();
  if (state.demoMode) setNotice('Demo mode is active. No pedal commands will be sent.');
  else void connectPrime();
});
el('effect-slots').addEventListener('click', (event) => {
  const button = event.target.closest('[data-slot]');
  if (!button) return;
  const slot = Number(button.dataset.slot);
  if (state.demoMode) {
    const effect = demoEffects[slot - 1];
    effect.state = effect.state === 'ON' ? 'OFF' : 'ON';
    renderEffects();
    return setNotice(`DEMO · slot ${slot} toggled locally. No pedal command was sent.`);
  }
  const effect = effectsSnapshot?.slots.find((item) => item.number === slot);
  if (!effect || effect.evidence !== 'CONFIRMED' || !['ON', 'OFF'].includes(effect.state)) return setNotice('Sync a confirmed populated slot before toggling it.', 'error');
  void setEffectFromBrowser(slot, effect.state === 'ON' ? 'OFF' : 'ON');
});
el('footswitch-grid').addEventListener('click', (event) => {
  const button = event.target.closest('[data-foot-switch]');
  if (button) void pressFootswitch(Number(button.dataset.footSwitch), button.dataset.effectState);
});
el('prepare-overwrite').addEventListener('click', () => void prepareOverwrite());
el('backup-select').addEventListener('change', () => {
  refreshDeleteBackupControl();
  void prepareRestore();
});
el('delete-backup').addEventListener('click', () => void deleteSelectedBackup());
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-apply-operation]');
  if (button) {
    const kind = button.closest('#overwrite-preview') ? 'overwrite' : 'restore';
    void applyReviewedOperation(button.dataset.applyOperation, kind);
  }
  const resumeButton = event.target.closest('[data-resume-operation]');
  if (resumeButton) void resumeReviewedOperation(resumeButton.dataset.resumeOperation);
});

render();
void refreshBackups();
if (!state.demoMode) void connectPrime({ automatic: true });
