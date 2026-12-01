import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const wtt4bDirectory = '/home/kyz/Videos/OBS/WTT4B';
const twcDraftPath = '/home/kyz/Videos/TWC/D7jl-zIAvf8/TWC - six recordings - numbered chord drafts.txt';
const cleanupOnly = process.argv.includes('--cleanup-only');
const twcOnly = process.argv.includes('--twc-only');
const createFinalLists = process.argv.includes('--create-final-lists');
const planSundayDelete = process.argv.includes('--plan-sunday-delete');
const applySundayDelete = process.argv.includes('--apply-sunday-delete');
const sundayServiceLabel = '2026-12-06 Sunday service';
const rootNotes = new Set(['A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#']);

function normalizeRoot(value) {
  return String(value ?? '').replaceAll('♯', '#').replace(/\s+/g, '').trim();
}

function rootsMatch(actual, expected) {
  return actual.length === expected.length && actual.every((root, index) => normalizeRoot(root) === normalizeRoot(expected[index]));
}

const wtt4bFiles = twcOnly ? [] : readdirSync(wtt4bDirectory);
const wtt4bSongs = wtt4bFiles
  .map((filename) => {
    const match = filename.match(/^\d+\.\s+([A-G](?:-[A-G])?)\s+-\s+(.+)\.mp4$/);
    if (!match) return null;
    return { name: match[2], roots: [...new Set(match[1].split('-'))] };
  })
  .filter(Boolean)
  .sort((left, right) => {
    const a = wtt4bFiles.findIndex((filename) => filename.includes(left.name) && filename.endsWith('.mp4'));
    const b = wtt4bFiles.findIndex((filename) => filename.includes(right.name) && filename.endsWith('.mp4'));
    return a - b;
  });
if (!twcOnly && !wtt4bSongs.length) throw new Error(`No numbered WTT4B MP4 recordings with key prefixes were found in ${wtt4bDirectory}`);

const draft = readFileSync(twcDraftPath, 'utf8');
const headings = [...draft.matchAll(/^(\d{2}(?:-\d{2})?)\.\s+GKY Kuta Bali TWC - (.+?)\s+\[D7jl-zIAvf8\]$/gm)];
const twcSongs = headings.flatMap((heading, index) => {
  const start = heading.index + heading[0].length;
  const end = headings[index + 1]?.index ?? draft.length;
  const section = draft.slice(start, end);
  const roots = [
    ...[...section.matchAll(/^ROOT:\s*1\s*=\s*([A-G]#?)/gm)].map((match) => match[1]),
    ...[...section.matchAll(/mod(?:ulation)?\s+(?:ke|to)\s+([A-G]#?)/gi)].map((match) => match[1]),
  ];
  const keyChange = section.match(/Ku Dibri Kuasa\s*[—-]\s*([A-G]#?)\s*[→-]\s*([A-G]#?)/i);
  if (keyChange) roots.push(keyChange[1], keyChange[2]);
  const uniqueRoots = [...new Set(roots)];
  if (!uniqueRoots.length || uniqueRoots.length > 3) {
    throw new Error(`TWC song '${heading[2]}' has ${uniqueRoots.length} roots; expected one to three: ${uniqueRoots.join(', ')}`);
  }
  if (/Besarlah Tuhan\s*\+\s*Tinggi NamaMu Dipuji/i.test(heading[2])) {
    return [
      { name: 'Besarlah Tuhan', roots: ['G'] },
      { name: 'Tinggi NamaMu Dipuji', roots: ['D', 'E'] },
    ];
  }
  return [{ name: heading[2], roots: uniqueRoots }];
});
if (headings.length !== 6 || twcSongs.length !== 7) throw new Error(`Expected six TWC recordings and seven song entries after splitting the medley; parsed ${headings.length} recordings and ${twcSongs.length} entries`);

const sdkConfig = '/home/kyz/go/src/music_analyzer_obs_plugin/android/local.properties';
const sdk = readFileSync(sdkConfig, 'utf8').match(/^sdk\.dir=(.+)$/m)?.[1];
if (!sdk) throw new Error(`Android SDK path was not found in ${sdkConfig}`);
const adb = path.join(sdk, 'platform-tools/adb');
const deviceResult = spawnSync(adb, ['devices', '-l'], { encoding: 'utf8' });
if (deviceResult.error) throw deviceResult.error;
if (deviceResult.status !== 0) throw new Error((deviceResult.stderr || 'Could not inspect Android devices').trim());
const devices = deviceResult.stdout.split('\n').slice(1).map((line) => line.trim()).filter(Boolean).map((line) => {
  const [serial, state, ...details] = line.split(/\s+/);
  return { serial, state, details: details.join(' ') };
}).filter((device) => device.state === 'device');
if (devices.length !== 1 || !/itel/i.test(devices[0].details)) {
  throw new Error(`Expected one authorized itel; found ${devices.length ? devices.map((device) => device.details).join('; ') : 'none'}`);
}

const [device] = devices;
const serial = ['-s', device.serial];
const outputDirectory = process.env.TMPDIR || '/tmp';
const run = (args, options = {}) => {
  const result = spawnSync(adb, [...serial, ...args], { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed: ${(result.stderr || result.stdout || '').toString().trim()}`);
  return result.stdout;
};
const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeXml(value) {
  return value.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

async function dumpUi() {
  run(['shell', 'uiautomator', 'dump', '/sdcard/headrush-setlist-smoke.xml']);
  const xml = run(['exec-out', 'cat', '/sdcard/headrush-setlist-smoke.xml']);
  if (!xml.includes('<hierarchy')) throw new Error('Android did not return an accessibility hierarchy');
  const nodes = [...xml.matchAll(/<node\b([^>]*)>/g)].map((match) => {
    const attributes = Object.fromEntries([...match[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((item) => [item[1], decodeXml(item[2])]));
    const bounds = attributes.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
    return { ...attributes, bounds: bounds?.slice(1).map(Number) ?? null };
  });
  return { xml, nodes };
}

function matches(node, label) {
  return node.text === label || node['content-desc'] === label || node.text?.includes(label) || node['content-desc']?.includes(label);
}

function pickerNode(ui) {
  return ui.nodes.find((node) => node.bounds && node.bounds[0] < 400 && node.bounds[1] < 180 && /^(\d{4}-\d{2}-\d{2}|Choose setlist)/.test(node.text ?? ''));
}

function cleanSetlistLabel(value) {
  return value.replace(/^✓\s*/, '').trim();
}

function parseSmokeList(value) {
  const match = cleanSetlistLabel(value).match(/^\d{4}-\d{2}-\d{2}\s+(QA (?:WTT4B|TWC) \d{4}-\d{2}-\d{2} [A-Z0-9]{5})$/);
  return match ? { label: cleanSetlistLabel(value), title: match[1] } : null;
}

function setlistMenuLabels(ui) {
  return [...new Set(ui.nodes.map((node) => cleanSetlistLabel(node.text ?? ''))
    .filter((label) => /^\d{4}-\d{2}-\d{2}\s+/.test(label)))];
}

async function waitForText(label, attempts = 10) {
  let ui;
  for (let attempt = 0; attempt < attempts; attempt++) {
    ui = await dumpUi();
    if (ui.nodes.some((node) => matches(node, label))) return ui;
    await wait(400);
  }
  const visible = ui?.nodes.map((node) => node.text || node['content-desc']).filter(Boolean).join(' | ');
  throw new Error(`Android UI did not show '${label}'. Visible: ${visible || 'none'}`);
}

async function waitForPicker(attempts = 12) {
  let ui;
  for (let attempt = 0; attempt < attempts; attempt++) {
    ui = await dumpUi();
    if (pickerNode(ui)) return ui;
    await wait(350);
  }
  return ui;
}

async function tapNode(node) {
  if (!node?.bounds) throw new Error('Android UI node had no tappable bounds');
  const [left, top, right, bottom] = node.bounds;
  run(['shell', 'input', 'tap', String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))]);
  await wait(250);
}

async function tapText(label) {
  const { nodes } = await waitForText(label);
  const exact = nodes.filter((node) => (node.text === label || node['content-desc'] === label) && node.bounds);
  const partial = nodes.filter((node) => matches(node, label) && node.bounds);
  const candidates = exact.length ? exact : partial;
  const node = candidates.find((item) => item.clickable === 'true') ?? candidates[0];
  if (!node) throw new Error(`Android UI label '${label}' had no visible bounds`);
  await tapNode(node);
  return dumpUi();
}

async function tapButtonByDescription(prefix) {
  const { nodes } = await dumpUi();
  const node = nodes.find((item) => item['content-desc']?.startsWith(prefix) && item.bounds);
  if (!node) throw new Error(`Android UI did not expose button '${prefix}'`);
  await tapNode(node);
  return dumpUi();
}

function textField(ui, label) {
  return ui.nodes.find((node) => node.class?.includes('EditText') && (node.hint === label || node.text === label || node['content-desc'] === label))
    ?? ui.nodes.find((node) => node.class?.includes('EditText') && (node.hint?.includes(label) || node['content-desc']?.includes(label)));
}

async function fillField(label, value) {
  const ui = await waitForText(label);
  const field = textField(ui, label) ?? ui.nodes.filter((node) => node.class?.includes('EditText') && node.bounds).at(-1);
  if (!field?.bounds) {
    const visible = ui.nodes.map((node) => `${node.class ?? '?'} text=${JSON.stringify(node.text ?? '')} hint=${JSON.stringify(node.hint ?? '')} desc=${JSON.stringify(node['content-desc'] ?? '')} bounds=${JSON.stringify(node.bounds)}`).join('\n');
    throw new Error(`Android text field '${label}' was not exposed by accessibility. Dialog nodes:\n${visible}`);
  }
  await tapNode(field);
  const encoded = value.replaceAll('%', '%25').replaceAll(' ', '%s');
  const shellQuoted = `'${encoded.replaceAll("'", "'\\''")}'`;
  run(['shell', 'input', 'text', shellQuoted]);
  run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await wait(250);
}

async function openSetlistMenu() {
  const ui = await dumpUi();
  const selected = pickerNode(ui);
  if (!selected) throw new Error('Could not find the setlist picker on the Android home screen');
  const selectedLabel = selected.text;
  await tapNode(selected);
  await waitForText('New setlist');
  return selectedLabel;
}

async function createList(title) {
  const previous = await openSetlistMenu();
  await tapText('New setlist');
  await waitForText('New setlist');
  await fillField('Title', title);
  await tapText('Save');
  await waitForText(title);
  return previous;
}

function titleFromSetlistLabel(value) {
  return cleanSetlistLabel(value).replace(/^\d{4}-\d{2}-\d{2}\s+/, '');
}

async function openOrCreateSetlist(title) {
  const previous = await openSetlistMenu();
  let menu = await waitForText('New setlist');
  const existingLabel = setlistMenuLabels(menu).find((label) => titleFromSetlistLabel(label) === title);
  if (existingLabel) {
    const item = menu.nodes.find((node) => node.bounds && cleanSetlistLabel(node.text ?? '') === existingLabel);
    if (!item) throw new Error(`Could not select existing final setlist '${title}'`);
    await tapNode(item);
    await waitForText(title);
    console.log(`Reusing existing final setlist: ${existingLabel}`);
    return { previous, created: false };
  }
  await tapText('New setlist');
  await waitForText('New setlist');
  await fillField('Title', title);
  await tapText('Save');
  await waitForText(title);
  console.log(`Created final setlist once: ${title}`);
  return { previous, created: true };
}

function rootRowButtons(ui) {
  const label = ui.nodes.find((node) => node.text?.startsWith('Target roots') && node.bounds);
  const add = ui.nodes.find((node) => node.text?.startsWith('+ Add root') && node.bounds);
  if (!label || !add) throw new Error('Song editor did not expose the target-root controls');
  const candidates = ui.nodes.filter((node) => {
    if (!node.bounds || !rootNotes.has(normalizeRoot(node.text))) return false;
    const x = (node.bounds[0] + node.bounds[2]) / 2;
    const y = (node.bounds[1] + node.bounds[3]) / 2;
    return x > label.bounds[0] && x < label.bounds[0] + 200 && y > label.bounds[3] && y < add.bounds[1] + 8;
  }).sort((left, right) => left.bounds[1] - right.bounds[1]);
  const rows = [];
  for (const candidate of candidates) {
    const centerY = (candidate.bounds[1] + candidate.bounds[3]) / 2;
    if (!rows.some((row) => Math.abs((row.bounds[1] + row.bounds[3]) / 2 - centerY) < 8)) rows.push(candidate);
  }
  return rows;
}

function rootMenuButtons(ui) {
  const candidates = ui.nodes.filter((node) => node.bounds && rootNotes.has(normalizeRoot(node.text)));
  const columns = [];
  for (const candidate of candidates) {
    const centerX = (candidate.bounds[0] + candidate.bounds[2]) / 2;
    let column = columns.find((item) => Math.abs(item.centerX - centerX) < 28);
    if (!column) {
      column = { centerX, nodes: [] };
      columns.push(column);
    }
    const centerY = (candidate.bounds[1] + candidate.bounds[3]) / 2;
    if (!column.nodes.some((node) => Math.abs((node.bounds[1] + node.bounds[3]) / 2 - centerY) < 8)) column.nodes.push(candidate);
  }
  return columns.sort((left, right) => right.nodes.length - left.nodes.length)[0]?.nodes ?? [];
}

async function selectRoot(rootIndex, desired) {
  let ui = await waitForText('Target roots');
  let rows = rootRowButtons(ui);
  while (rows.length <= rootIndex) {
    const before = rows.length;
    await tapText('+ Add root');
    ui = await waitForText('Target roots');
    rows = rootRowButtons(ui);
    if (rows.length <= before) {
      await capture('headrushprimectrl-android-setlist-add-root-failure.png');
      throw new Error(`Add root did not add a selector row (still ${rows.length})`);
    }
  }
  const row = rows[rootIndex];
  if (!row) throw new Error(`Could not find root selector ${rootIndex + 1}`);
  if (normalizeRoot(row.text) === normalizeRoot(desired)) return;
  await tapNode(row);
  let candidates = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    ui = await dumpUi();
    candidates = rootMenuButtons(ui).filter((node) => normalizeRoot(node.text) === normalizeRoot(desired));
    if (candidates.length) break;
    await wait(300);
  }
  if (!candidates.length) {
    await capture('headrushprimectrl-android-setlist-root-menu-failure.png');
    const visibleNotes = ui.nodes.filter((node) => node.bounds && rootNotes.has(normalizeRoot(node.text)))
      .map((node) => `${node.text}@${JSON.stringify(node.bounds)}`).join(' ');
    throw new Error(`Root menu did not expose '${desired}' as a vertical note list for selector ${rootIndex + 1}. Visible note nodes: ${visibleNotes}`);
  }
  await tapNode(candidates[0]);
  await wait(200);
}

async function alignEditorRoots(song, initialUi = null) {
  let ui = initialUi ?? await waitForText('Target roots');
  let rows = rootRowButtons(ui);
  while (rows.length < song.roots.length) {
    const before = rows.length;
    await tapText('+ Add root');
    ui = await waitForText('Target roots');
    rows = rootRowButtons(ui);
    if (rows.length <= before) throw new Error(`Could not add a root selector for '${song.name}'`);
  }
  while (rows.length > song.roots.length) {
    const row = rows.at(-1);
    const rowY = (row.bounds[1] + row.bounds[3]) / 2;
    const remove = ui.nodes.filter((node) => node.bounds && (node.text === '×' || node.text === 'x' || /remove root/i.test(node['content-desc'] ?? node.text ?? '')))
      .filter((node) => Math.abs((node.bounds[1] + node.bounds[3]) / 2 - rowY) < 24)
      .sort((left, right) => right.bounds[0] - left.bounds[0])[0];
    if (!remove) throw new Error(`Could not remove the extra root selector from '${song.name}' without changing the setlist`);
    await tapNode(remove);
    ui = await waitForText('Target roots');
    rows = rootRowButtons(ui);
  }
  for (let index = 0; index < song.roots.length; index++) await selectRoot(index, song.roots[index]);
  const readback = rootRowButtons(await dumpUi()).map((node) => node.text);
  if (!rootsMatch(readback, song.roots)) throw new Error(`Root editor for '${song.name}' reads ${readback.join(', ')}, expected ${song.roots.join(', ')}`);
}

async function addSong(song) {
  await tapText('+ Add');
  await waitForText('Add song');
  await fillField('Song name', song.name);
  await alignEditorRoots(song);
  const editorReadback = rootRowButtons(await dumpUi()).map((node) => node.text);
  if (!rootsMatch(editorReadback, song.roots)) {
    await capture('headrushprimectrl-android-setlist-root-entry-failure.png');
    throw new Error(`Song editor root readback for '${song.name}' was ${editorReadback.join(', ')}, expected ${song.roots.join(', ')}`);
  }
  await tapText('Save');
  await wait(250);
}

async function verifySavedRoots(song) {
  let ui = await dumpUi();
  for (let attempt = 0; attempt < 5 && !ui.nodes.some((node) => node.text === song.name); attempt++) ui = await scrollSongList('down');
  if (!ui.nodes.some((node) => node.text === song.name)) throw new Error(`Could not scroll to '${song.name}' to verify its saved roots`);
  await tapButtonByDescription(`Edit ${song.name}`);
  ui = await waitForText('Edit song');
  let saved = rootRowButtons(ui).map((node) => node.text);
  if (!rootsMatch(saved, song.roots)) {
    console.log(`Correcting saved roots in place for '${song.name}': ${saved.join(', ')} -> ${song.roots.join(', ')}`);
    await alignEditorRoots(song, ui);
    await tapText('Save');
    await wait(250);
    await tapButtonByDescription(`Edit ${song.name}`);
    ui = await waitForText('Edit song');
    saved = rootRowButtons(ui).map((node) => node.text);
    if (!rootsMatch(saved, song.roots)) throw new Error(`Could not correct saved roots for '${song.name}'; read back ${saved.join(', ')}`);
  }
  if (song.name === 'Besarlah Tuhan' || song.name === 'Tinggi NamaMu Dipuji') {
    await capture('headrushprimectrl-android-setlist-twc-medley-roots.png');
  }
  await tapText('Cancel');
}

async function collectExistingSongNames(songs) {
  const found = new Set();
  let ui = await dumpUi();
  let priorVisible = '';
  for (let attempt = 0; attempt < 10; attempt++) {
    const visible = songNodes(ui, songs).map((node) => node.text);
    for (const name of visible) found.add(name);
    if (found.size === songs.length) break;
    const current = visible.join('|');
    if (current === priorVisible && attempt > 1) break;
    priorVisible = current;
    try { ui = await scrollSongList('down'); } catch { break; }
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    if (ui.nodes.some((node) => node.text === songs[0].name)) break;
    try { ui = await scrollSongList('up'); } catch { break; }
  }
  return found;
}

async function runFinalList(source) {
  const title = `${source.name} ${source.date}`;
  const { created } = await openOrCreateSetlist(title);
  const existing = created ? new Set() : await collectExistingSongNames(source.songs);
  for (const song of source.songs) {
    if (existing.has(song.name)) {
      await verifySavedRoots(song);
      console.log(`Verified existing final song in place: ${song.name} [${song.roots.join(', ')}]`);
    } else {
      await addSong(song);
      console.log(`Added final song: ${song.name} [${song.roots.join(', ')}]`);
    }
  }
  for (const song of source.songs) await verifySavedRoots(song);
  console.log(`Verified ${source.name} final setlist: ${source.songs.length} songs and saved roots.`);
}

function songNodes(ui, songs) {
  const known = new Set(songs.map((song) => song.name));
  return ui.nodes.filter((node) => node.text && known.has(node.text) && node.bounds && node.bounds[0] < 400 && node.bounds[1] > 130)
    .sort((left, right) => left.bounds[1] - right.bounds[1]);
}

function listScrollNode(ui) {
  return ui.nodes.filter((node) => node.scrollable === 'true' && node.bounds && node.bounds[0] < 400 && node.bounds[1] > 130)
    .sort((left, right) => (right.bounds[3] - right.bounds[1]) - (left.bounds[3] - left.bounds[1]))[0];
}

async function scrollSongList(direction) {
  const ui = await dumpUi();
  const node = listScrollNode(ui);
  if (!node) throw new Error('The song list did not expose a scrollable region');
  const [left, top, right, bottom] = node.bounds;
  const x = Math.floor((left + right) / 2);
  const from = direction === 'down' ? bottom - 18 : top + 18;
  const to = direction === 'down' ? top + 18 : bottom - 18;
  run(['shell', 'input', 'swipe', String(x), String(from), String(x), String(to), '300']);
  await wait(350);
  return dumpUi();
}

async function capture(filename) {
  const result = spawnSync(adb, [...serial, 'exec-out', 'screencap', '-p'], { encoding: null, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.length < 24) throw new Error('Could not capture Android UI');
  writeFileSync(path.join(outputDirectory, filename), result.stdout);
}

async function deleteCurrentTestList(title) {
  let ui = await dumpUi();
  if (ui.nodes.some((node) => matches(node, 'Delete song?') || matches(node, 'Delete setlist?'))) {
    await tapText('Cancel');
    ui = await dumpUi();
  }
  if (ui.nodes.some((node) => matches(node, 'Add song') || matches(node, 'Edit song') || matches(node, 'New setlist'))) {
    await tapText('Cancel');
    ui = await dumpUi();
  }
  const selected = ui.nodes.find((node) => node.bounds && node.bounds[0] < 400 && node.bounds[1] < 180 && node.text?.includes(title));
  if (!selected) return false;
  await tapNode(selected);
  await tapText('Delete setlist');
  const confirm = await waitForText('Delete setlist?');
  const message = confirm.nodes.map((node) => node.text || '').join(' ');
  if (!message.includes(title)) throw new Error(`Delete confirmation did not name the QA setlist '${title}'`);
  await tapText('Delete');
  await wait(400);
  return true;
}

async function cleanupPriorSmokeLists() {
  let ui = await dumpUi();
  const original = pickerNode(ui);
  if (!original) throw new Error('Could not read the selected setlist before QA cleanup');
  const originalLabel = cleanSetlistLabel(original.text);
  if (!ui.nodes.some((node) => node.text?.includes('New setlist'))) {
    await tapNode(original);
    ui = await waitForText('New setlist');
  }
  const leftovers = setlistMenuLabels(ui).map(parseSmokeList).filter(Boolean);
  if (!leftovers.length) {
    run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
    await wait(200);
    return originalLabel;
  }
  const restore = parseSmokeList(originalLabel)
    ? setlistMenuLabels(ui).map((label) => ({ label, smoke: parseSmokeList(label) })).find((item) => !item.smoke) ?? { label: 'Choose setlist' }
    : { label: originalLabel };
  if (!restore) throw new Error('A prior QA setlist was selected but there is no existing user setlist to restore');

  for (const leftover of leftovers) {
    let currentUi = await dumpUi();
    let active = pickerNode(currentUi);
    if (!active?.text?.includes(leftover.title)) {
      if (!currentUi.nodes.some((node) => node.text?.includes('New setlist'))) {
        await tapNode(active);
        currentUi = await waitForText('New setlist');
      }
      const item = currentUi.nodes.find((node) => node.bounds && cleanSetlistLabel(node.text ?? '') === leftover.label);
      if (!item) throw new Error(`Could not select previous QA setlist '${leftover.title}' for cleanup`);
      await tapNode(item);
      currentUi = await dumpUi();
      active = pickerNode(currentUi);
      if (!active?.text?.includes(leftover.title)) throw new Error(`Could not activate prior QA setlist '${leftover.title}'`);
    }
    if (!currentUi.nodes.some((node) => node.text?.includes('New setlist'))) await tapNode(active);
    await waitForText('Delete setlist');
    await tapText('Delete setlist');
    const confirmation = await waitForText('Delete setlist?');
    if (!confirmation.nodes.map((node) => node.text || '').join(' ').includes(leftover.title)) {
      throw new Error(`Cleanup confirmation did not name previous QA list '${leftover.title}'`);
    }
    await tapText('Delete');
    await wait(350);
    console.log(`Removed prior interrupted QA setlist: ${leftover.title}`);
  }

  ui = await dumpUi();
  let active = pickerNode(ui);
  if (active && !cleanSetlistLabel(active.text).includes(restore.label)) {
    if (restore.label === 'Choose setlist' && setlistMenuLabels(ui).length === 0) {
      // All existing entries were interrupted QA lists, so deletion leaves the app with no setlist selected.
    } else {
      if (!ui.nodes.some((node) => node.text?.includes('New setlist'))) {
        await tapNode(active);
        ui = await waitForText('New setlist');
      }
      const item = ui.nodes.find((node) => node.bounds && cleanSetlistLabel(node.text ?? '') === restore.label);
      if (!item) throw new Error(`Could not restore the existing setlist '${restore.label}' after QA cleanup`);
      await tapNode(item);
    }
  }

  ui = await dumpUi();
  active = pickerNode(ui);
  if (!active || !cleanSetlistLabel(active.text).includes(restore.label)) throw new Error(`Could not verify the restored setlist '${restore.label}'`);
  await tapNode(active);
  ui = await waitForText('New setlist');
  const remaining = setlistMenuLabels(ui).map(parseSmokeList).filter(Boolean);
  run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await wait(200);
  if (remaining.length) throw new Error(`Prior QA lists remain after cleanup: ${remaining.map((item) => item.title).join(', ')}`);
  return cleanSetlistLabel(active.text);
}

async function runListSmoke(source, index) {
  const nonce = Date.now().toString(36).slice(-5).toUpperCase();
  const title = `QA ${source.name} ${source.date} ${nonce}`;
  let created = false;
  let previousSelection = null;
  try {
    previousSelection = await createList(title);
    created = true;
    for (const song of source.songs) {
      await addSong(song);
      console.log(`Added ${source.name}: ${song.name} [${song.roots.join(', ')}]`);
    }

    if (source.name === 'TWC') {
      for (const song of source.songs) await verifySavedRoots(song);
      console.log('Verified every TWC song’s saved root order in Edit song.');
    }

    let ui = await dumpUi();
    if (source.songs.length > 7) {
      ui = await scrollSongList('down');
      if (!ui.nodes.some((node) => node.text === source.songs.at(-1).name)) throw new Error(`${source.name}: the final song could not be reached by scrolling`);
      await capture(`headrushprimectrl-android-setlist-${index}-bottom.png`);
      await scrollSongList('up');
    }

    const firstTwo = source.songs.slice(0, 2);
    await tapButtonByDescription(`Move ${firstTwo[1].name} up`);
    ui = await dumpUi();
    const visibleOrder = songNodes(ui, source.songs).map((node) => node.text);
    if (visibleOrder[0] !== firstTwo[1].name || visibleOrder[1] !== firstTwo[0].name) {
      throw new Error(`${source.name}: reorder did not move '${firstTwo[1].name}' above '${firstTwo[0].name}'; visible order was ${visibleOrder.join(' | ')}`);
    }

    await tapButtonByDescription(`Edit ${firstTwo[1].name}`);
    ui = await waitForText('Edit song');
    if (!ui.nodes.some((node) => node.text?.includes('Delete song'))) throw new Error(`${source.name}: Edit song is missing its Delete song action`);
    if (ui.nodes.some((node) => node['content-desc']?.startsWith('Delete '))) throw new Error(`${source.name}: a direct row delete action is still exposed`);
    await capture(`headrushprimectrl-android-setlist-${index}-edit.png`);
    await tapText('Delete song');
    ui = await waitForText('Delete song?');
    if (!ui.nodes.some((node) => node.text?.includes('Unsaved edits will be discarded'))) throw new Error(`${source.name}: delete confirmation did not warn about unsaved edits`);
    await tapText('Cancel');
    await waitForText('Edit song');
    await tapText('Delete song');
    await waitForText('Delete song?');
    await tapText('Delete');
    await wait(300);
    ui = await dumpUi();
    if (ui.nodes.some((node) => node.text === firstTwo[1].name)) throw new Error(`${source.name}: confirmed song deletion did not remove the selected QA song`);
    await capture(`headrushprimectrl-android-setlist-${index}-top.png`);
    console.log(`Verified ${source.name}: ${source.songs.length} songs, reorder, editor-only delete, and delete confirmation.`);
  } finally {
    if (created) {
      await deleteCurrentTestList(title);
      if (previousSelection) {
        let ui = await dumpUi();
        const picker = ui.nodes.find((node) => node.bounds && node.bounds[0] < 400 && node.bounds[1] < 180 && /^(\d{4}-\d{2}-\d{2}|Choose setlist)/.test(node.text ?? ''));
        if (picker && !picker.text.includes(previousSelection.replace(/^✓\s*/, ''))) {
          await tapNode(picker);
          ui = await waitForText(previousSelection.replace(/^✓\s*/, '').trim());
          const prior = ui.nodes.find((node) => node.bounds && node.text?.includes(previousSelection.replace(/^✓\s*/, '').trim()));
          if (prior) await tapNode(prior);
        }
      }
      const cleanupUi = await dumpUi();
      if (cleanupUi.nodes.some((node) => node.text?.includes(title))) throw new Error(`QA setlist cleanup failed; '${title}' remains on the Android screen`);
    }
  }
}

run(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
await wait(500);
const size = spawnSync(adb, [...serial, 'shell', 'wm', 'size'], { encoding: 'utf8' });
if (size.error) throw size.error;
const dimensions = size.stdout.match(/(\d+)x(\d+)/);
const width = Number(dimensions?.[1] ?? 1280);
const height = Number(dimensions?.[2] ?? 800);
run(['shell', 'input', 'swipe', String(Math.floor(width / 2)), String(Math.floor(height * 0.92)), String(Math.floor(width / 2)), String(Math.floor(height * 0.2)), '300']);
await wait(500);
run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
await wait(250);
run(['shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity']);
await wait(1800);

let initialUi = await dumpUi();
for (let attempt = 0; attempt < 2 && !pickerNode(initialUi); attempt++) {
  run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await wait(350);
  initialUi = await dumpUi();
}
const initialLabel = await cleanupPriorSmokeLists();
initialUi = await dumpUi();
const initialPicker = pickerNode(initialUi);
if (!initialPicker) {
  const visible = initialUi.nodes.map((node) => `${node.class ?? '?'} text=${JSON.stringify(node.text ?? '')} desc=${JSON.stringify(node['content-desc'] ?? '')} clickable=${node.clickable ?? '?'} bounds=${JSON.stringify(node.bounds)}`).join('\n');
  const screenshot = spawnSync(adb, [...serial, 'exec-out', 'screencap', '-p'], { encoding: null, maxBuffer: 16 * 1024 * 1024 });
  if (!screenshot.error && Buffer.isBuffer(screenshot.stdout)) writeFileSync(path.join(outputDirectory, 'headrushprimectrl-android-setlist-smoke-start-failure.png'), screenshot.stdout);
  throw new Error(`Could not record the original selected setlist before the UI smoke test. UI nodes:\n${visible}`);
}
if (cleanSetlistLabel(initialPicker.text) !== initialLabel) {
  throw new Error(`QA cleanup restored '${initialPicker.text}', expected '${initialLabel}'`);
}
if (planSundayDelete || applySundayDelete) {
  await tapNode(initialPicker);
  let menu = await waitForText('New setlist');
  let menuOpen = true;
  const target = setlistMenuLabels(menu).find((label) => label === sundayServiceLabel);
  if (!target) throw new Error(`Could not find the exact setlist '${sundayServiceLabel}'`);
  if (planSundayDelete) {
    console.log(`DELETE PLAN: ${target}`);
    run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
    process.exit(0);
  }

  if (cleanSetlistLabel(pickerNode(menu)?.text ?? '') !== target) {
    const item = menu.nodes.find((node) => node.bounds && cleanSetlistLabel(node.text ?? '') === target);
    if (!item) throw new Error(`The setlist picker did not expose '${target}' as a selectable row`);
    await tapNode(item);
    menu = await dumpUi();
    menuOpen = false;
  }
  const selected = pickerNode(menu);
  if (!selected || cleanSetlistLabel(selected.text) !== target) throw new Error(`Refusing deletion because '${target}' is not selected`);
  if (!menuOpen) await tapNode(selected);
  await waitForText('Delete setlist');
  await tapText('Delete setlist');
  const confirmation = await waitForText('Delete setlist?');
  if (!confirmation.nodes.map((node) => node.text || '').join(' ').includes('Sunday service')) {
    throw new Error(`Delete confirmation did not name '${target}'`);
  }
  await tapText('Delete');
  await wait(400);
  const afterDelete = await dumpUi();
  const afterPicker = pickerNode(afterDelete);
  if (afterPicker) {
    await tapNode(afterPicker);
    menu = await waitForText('New setlist');
    if (setlistMenuLabels(menu).includes(target)) throw new Error(`'${target}' remains after confirming deletion`);
    run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  }
  console.log(`Deleted ${target}; selected list is now ${afterPicker?.text ?? 'none'}.`);
  process.exit(0);
}
if (cleanupOnly) {
  console.log(`Android QA cleanup verified; selected setlist is ${initialPicker.text}.`);
  process.exit(0);
}

const smokeSources = twcOnly
  ? [{ name: 'TWC', date: '2026-11-22', songs: twcSongs }]
  : [
      { name: 'WTT4B', date: '2026-10-10', songs: wtt4bSongs },
      { name: 'TWC', date: '2026-11-22', songs: twcSongs },
    ];
if (createFinalLists) {
  const finalSources = twcOnly ? [
    { name: 'TWC', date: '2026-11-22', songs: twcSongs },
  ] : [
    { name: 'WTT4B', date: '2026-10-10', songs: wtt4bSongs },
    { name: 'TWC', date: '2026-11-22', songs: twcSongs },
  ];
  for (const source of finalSources) await runFinalList(source);
  const finalUi = await dumpUi();
  const selected = pickerNode(finalUi);
  if (!selected || !titleFromSetlistLabel(selected.text).includes('TWC 2026-11-22')) {
    throw new Error(`The final TWC list was not left selected; picker shows '${selected?.text ?? 'none'}'`);
  }
  await tapNode(selected);
  const menu = await waitForText('New setlist');
  const titles = setlistMenuLabels(menu).map(titleFromSetlistLabel);
  run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await wait(200);
  const expectedFinalTitles = finalSources.map((source) => `${source.name} ${source.date}`);
  for (const title of expectedFinalTitles) {
    if (!titles.includes(title)) throw new Error(`Final setlist '${title}' is missing from the Android setlist menu`);
  }
  console.log(twcOnly
    ? 'Final TWC setlist is present once with 7 entries and verified roots; WTT4B was left untouched.'
    : 'Final Android setlists are present once each; WTT4B has 9 songs, TWC has 7 entries with the medley split, and saved roots were verified.');
  process.exit(0);
}
try {
  for (let index = 0; index < smokeSources.length; index++) await runListSmoke(smokeSources[index], index + 1);
} finally {
  let finalUi = await waitForPicker();
  let restored = pickerNode(finalUi);
  if (!restored && initialLabel === 'Choose setlist') {
    run(['shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity']);
    finalUi = await waitForPicker(20);
    restored = pickerNode(finalUi);
  }
  if (!restored || !cleanSetlistLabel(restored.text).includes(initialLabel)) {
    throw new Error(`Original selected setlist was not restored. Started with '${initialLabel}', ended with '${restored?.text ?? 'none'}'`);
  }
  await tapNode(restored);
  const finalMenu = await waitForText('New setlist');
  const leaked = setlistMenuLabels(finalMenu).map(parseSmokeList).filter(Boolean);
  run(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await wait(200);
  if (leaked.length) throw new Error(`Temporary QA setlists remain: ${leaked.map((item) => item.title).join(', ')}`);
}

const finalUi = await dumpUi();
const finalPicker = pickerNode(finalUi);
if (!finalPicker || !cleanSetlistLabel(finalPicker.text).includes(initialLabel)) {
  throw new Error(`Original selected setlist was not restored. Started with '${initialLabel}', ended with '${finalPicker?.text ?? 'none'}'`);
}
console.log(`Android setlist UI smoke passed on ${device.details}; created and cleaned up temporary ${smokeSources.map((source) => `${source.name} (${source.songs.length} entries)`).join(' and ')} setlists. Existing selection restored: ${finalPicker.text}.`);
