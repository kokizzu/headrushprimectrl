export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const PITCH_PAD_NOTES = ['D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', 'C', 'C#'];
export const PITCH_SCENE_SWITCHES = [1, 2, 3, 5, 6, 7];

export function primeHostCandidates(value, fallbackHost = null) {
  const host = normalizeHost(value);
  if (host.toLowerCase() !== 'headrushprime.local' || !fallbackHost) return [host];
  const fallback = normalizeHost(fallbackHost);
  return fallback.toLowerCase() === host.toLowerCase() ? [host] : [host, fallback];
}

export function isPrimeHostUnreachable(error) {
  const message = String(error?.message ?? error ?? '');
  return /^Could not reach\b/.test(message) || ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT'].includes(error?.code);
}

export function isFullSizePrimeName(value) {
  return /^HeadRush Prime(?:_\d+)?$/i.test(String(value ?? '').trim());
}

const NOTE_VALUES = new Map(NOTE_NAMES.map((note, index) => [note, index]));

export function normalizeHost(value) {
  const host = String(value ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
  if (!host || /[/:?#\s]/.test(host)) throw new Error('Enter a host name or private IP');
  if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.local$/i.test(host)) return host;
  const octets = host.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
  const privateAddress = octets.length === 4 && octets.every((part) => part >= 0 && part <= 255) && (
    octets[0] === 10 ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 169 && octets[1] === 254)
  );
  if (!privateAddress) throw new Error('For safety, use headrushprime.local or the Prime private Wi-Fi address');
  return host;
}

export function semitoneOffset(target, playingRoot) {
  const targetValue = typeof target === 'number' ? target : NOTE_VALUES.get(String(target).replace('♯', '#'));
  const rootValue = typeof playingRoot === 'number' ? playingRoot : NOTE_VALUES.get(String(playingRoot).replace('♯', '#'));
  if (targetValue === undefined || rootValue === undefined) throw new Error('Unknown musical note');
  return ((targetValue - rootValue + 5 + 120) % 12) - 5;
}

export function recallTarget(target, playingRoot) {
  const offset = semitoneOffset(target, playingRoot);
  const zeroBased = offset + 5;
  return {
    note: typeof target === 'number' ? NOTE_NAMES[target] : String(target).replace('♯', '#'),
    offset,
    scene: Math.floor(zeroBased / 2) + 1,
    switchNumber: PITCH_SCENE_SWITCHES[Math.floor(zeroBased / 2)],
    side: zeroBased % 2 === 0 ? 'A' : 'B',
  };
}

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const numberValue = (value, fallback = null) => {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const stringValue = (value) => value == null ? '' : String(value);
const cleanOptional = (value) => {
  const text = stringValue(value).trim();
  return !text || text === '--' || /^no preset$/i.test(text) ? null : text;
};

export class PrimeRemoteError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'PrimeRemoteError';
    this.status = status;
  }
}

export class PrimeRemoteClient {
  constructor(host, fetchImpl = globalThis.fetch) {
    this.host = normalizeHost(host);
    this.fetchImpl = fetchImpl;
    this.connectedRigId = null;
  }

  async request(endpoint, { method = 'GET', body } = {}) {
    let response;
    let responseText = '';
    // A timed-out read is safe to retry; never replay a scene or effect write.
    const attempts = method === 'GET' ? 2 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        response = await this.fetchImpl(`http://${this.host}/api/v1${endpoint}`, {
          method,
          headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
          redirect: 'manual',
        });
        if (response.ok) responseText = await response.text();
        break;
      } catch (error) {
        if (method === 'GET' && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        throw new PrimeRemoteError(`Could not reach ${this.host}: ${error.message}`);
      }
    }
    if (response.status === 401) throw new PrimeRemoteError('Prime requires on-pedal approval. Approve the local connection on its screen, then retry.', 401);
    if (response.status === 403) throw new PrimeRemoteError('HeadRush Remote is off or access is denied. Enable Remote in Prime Wi-Fi settings.', 403);
    if (!response.ok) throw new PrimeRemoteError(`Prime Remote returned HTTP ${response.status} for ${endpoint}`, response.status);
    if (!responseText.trim()) return {};
    try {
      return JSON.parse(responseText);
    } catch (error) {
      throw new PrimeRemoteError(`Prime Remote returned invalid JSON for ${endpoint}: ${error.message}`, response.status);
    }
  }

  properties(path) {
    return this.request(`/object-properties${path}`);
  }

  async putProperties(path, values) {
    await this.request(`/object-properties${path}`, { method: 'PUT', body: values });
    return true;
  }

  async callMethod(path, method, args = []) {
    const result = await this.request(`/object-method${path}/${method}`, {
      method: 'POST',
      body: { arguments: args },
    });
    return result.methodReturnValue;
  }

  async connect() {
    const gui = await this.properties('/Evil/Gui');
    const deviceName = stringValue(gui.DeviceName).trim();
    const firmware = stringValue(gui.AppVersion).trim();
    if (!isFullSizePrimeName(deviceName)) {
      throw new PrimeRemoteError(`Expected the full-size HeadRush Prime; the editor reported '${deviceName || 'unknown device'}'`);
    }
    const rigs = await this.properties('/Evil/API/Rigs');
    const rigId = stringValue(rigs.loadedID).trim();
    if (!rigId || rigId === 'null') throw new PrimeRemoteError('Prime did not report a stable active rig ID');
    this.connectedRigId = rigId;
    return { deviceName, firmware, rigId, rigName: stringValue(rigs.loadedName).trim() || 'Unnamed rig' };
  }

  async currentRigId() {
    if (!this.connectedRigId) return null;
    try {
      const current = stringValue((await this.properties('/Evil/API/Rigs')).loadedID).trim();
      return current && current === this.connectedRigId ? current : null;
    } catch {
      return null;
    }
  }

  async lastScenePosition() {
    const rigId = await this.currentRigId();
    if (!rigId) return null;
    const footswitch = await this.properties('/Evil/Engine/FootSwitch');
    const scene = numberValue(footswitch.LastScene);
    const state = numberValue(footswitch.LastSceneState);
    if (scene === null || scene < 0 || scene > 7 || (state !== 0 && state !== 1)) return null;
    if (await this.currentRigId() !== rigId) return null;
    return { scene: scene + 1, side: state === 0 ? 'A' : 'B', rigId };
  }

  async readEffects() {
    const connection = await this.connect();
    const [chain, blockTypes] = await Promise.all([
      this.properties('/Evil/Engine/Patch/Chain'),
      this.properties('/Evil/API/Blocks'),
    ]);
    const modules = Array.isArray(blockTypes.ModuleTypes) ? blockTypes.ModuleTypes : [];
    const slots = await Promise.all(Array.from({ length: 14 }, async (_, index) => {
      const number = index + 1;
      const rawType = chain[`ModuleType${number}`];
      const name = typeof rawType === 'number' ? modules[rawType] : stringValue(rawType);
      if (/^empty(?: slot)?$/i.test(name)) return { number, name: 'Empty', state: 'EMPTY', evidence: 'CONFIRMED' };
      if (!name || name === 'null') return { number, name: null, state: 'UNKNOWN', evidence: 'UNKNOWN' };
      const path = encodeURIComponent(name.replaceAll(' ', '_')).replaceAll('%2F', '/');
      let properties;
      try {
        properties = await this.properties(`/Evil/Engine/Patch/${path}`);
      } catch {
        return { number, name, state: 'UNKNOWN', evidence: 'UNKNOWN' };
      }
      return { number, name, ...readEffectState(properties) };
    }));
    if (await this.currentRigId() !== connection.rigId) throw new PrimeRemoteError('Rig changed while effect sync was reading it; retry sync');
    return { ...connection, slots };
  }

  async readScenes() {
    const connection = await this.connect();
    const properties = await this.properties('/Evil/Engine/FootSwitch');
    const switches = {};
    for (let number = 1; number <= 8; number++) {
      const required = PITCH_SCENE_SWITCHES.includes(number);
      const mode = numberValue(properties[`ModeNew${number}`], 0);
      const numberOfStates = numberValue(properties[`SceneNumberOfStates${number}`], 1);
      const activeState = numberValue(properties[`SceneState${number}`], 0);
      if (![1, 2].includes(numberOfStates)) throw new PrimeRemoteError(`Switch ${number} reported unsupported scene state count ${numberOfStates}`);
      if (![0, 1].includes(activeState)) throw new PrimeRemoteError(`Switch ${number} reported unsupported active state ${activeState}`);
      switches[number] = {
        userLabel: stringValue(properties[`UserFootSwitchText${number}`]),
        mode,
        module: stringValue(properties[`Module${number}`]),
        operation: stringValue(properties[`Operation${number}`]),
        numberOfStates,
        activeState,
        a: readSceneState(properties, number, false, required),
        b: readSceneState(properties, number, true, required && numberOfStates === 2),
      };
    }
    if (await this.currentRigId() !== connection.rigId) throw new PrimeRemoteError('Rig changed while scene assignments were being read');
    return { ...connection, switches };
  }

  async writeScene(scene, configuration) {
    if (!Number.isInteger(scene) || scene < 1 || scene > 8) return false;
    const rigId = await this.currentRigId();
    if (!rigId) return false;
    const path = '/Evil/Engine/FootSwitch';
    const before = await this.properties(path);
    const states = numberValue(before[`SceneNumberOfStates${scene}`], 1);
    let setupStarted = false;
    const sceneProperty = new RegExp(`^(?:ModeNew|UserFootSwitchText|SceneNumberOfStates|Module|Operation|SceneState|(?:State2)?(?:SceneDoubleSwitch|ScenePathSwitch|MacroColour|SceneMIDIOut))${scene}$|^(?:State2)?Scene${scene}_(?:[1-9]|1[0-4])_Mode$|^(?:State2)?Scene${scene}Slot(?:[1-9]|1[0-4])Preset$`);
    const originalValues = Object.fromEntries(Object.entries(before).filter(([key]) => sceneProperty.test(key)));
    const rollbackSetup = async () => {
      if (!setupStarted || await this.currentRigId() !== rigId || !Object.keys(originalValues).length) return false;
      if (!(await this.putProperties(path, originalValues))) return false;
      for (let attempt = 0; attempt < 10; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
        if (await this.currentRigId() !== rigId) return false;
        const readback = await this.properties(path);
        if (Object.entries(originalValues).every(([key, value]) => stableStringify(readback[key]) === stableStringify(value))) return true;
      }
      return false;
    };

    if (configuration.mode === 2 && configuration.numberOfStates === 2 && states < 2) {
      try {
        if (numberValue(before[`ModeNew${scene}`], 0) !== 2) {
          const firstState = {
            [`ModeNew${scene}`]: 2,
            [`UserFootSwitchText${scene}`]: configuration.userLabel,
            [`SceneNumberOfStates${scene}`]: 1,
            [`Module${scene}`]: configuration.module,
            [`Operation${scene}`]: configuration.operation,
          };
          writeSceneState(firstState, scene, '', configuration.a);
          setupStarted = true;
          if (await this.currentRigId() !== rigId || !(await this.putProperties(path, firstState))) throw new PrimeRemoteError(`Could not prepare switch ${scene} as a scene`);
          let firstStateReady = false;
          for (let attempt = 0; attempt < 10; attempt++) {
            if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
            if (await this.currentRigId() !== rigId) throw new PrimeRemoteError(`Active rig changed while switch ${scene} was being prepared`);
            const readback = await this.properties(path);
            if (numberValue(readback[`ModeNew${scene}`], 0) === 2 && numberValue(readback[`SceneNumberOfStates${scene}`], 1) === 1) {
              firstStateReady = true;
              break;
            }
          }
          if (!firstStateReady) throw new PrimeRemoteError(`Switch ${scene} did not confirm its first scene state`);
        }

        if (await this.currentRigId() !== rigId) throw new PrimeRemoteError(`Active rig changed before adding state B to switch ${scene}`);
        setupStarted = true;
        const created = await this.callMethod(path, 'createNewSceneState', [scene - 1, 0]);
        if (created === false) throw new PrimeRemoteError(`Prime refused to create state B on switch ${scene}`);
        if (await this.currentRigId() !== rigId || !(await this.putProperties(path, { [`SceneNumberOfStates${scene}`]: 2 }))) {
          throw new PrimeRemoteError(`Prime did not accept the two-state assignment for switch ${scene}`);
        }
        let secondStateReady = false;
        for (let attempt = 0; attempt < 10; attempt++) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
          if (await this.currentRigId() !== rigId) throw new PrimeRemoteError(`Active rig changed while switch ${scene} state B was being created`);
          const readback = await this.properties(path);
          if (numberValue(readback[`SceneNumberOfStates${scene}`], 1) >= 2) {
            secondStateReady = true;
            break;
          }
        }
        if (!secondStateReady) throw new PrimeRemoteError(`Switch ${scene} did not confirm state B`);
      } catch (error) {
        if (setupStarted) {
          const restored = await rollbackSetup().catch(() => false);
          if (!restored) throw new PrimeRemoteError(`${error.message}; original switch ${scene} assignment could not be confirmed after rollback`);
          throw new PrimeRemoteError(`${error.message}; original switch ${scene} assignment was restored`);
        }
        throw error;
      }
    }
    const values = {
      [`ModeNew${scene}`]: configuration.mode,
      [`UserFootSwitchText${scene}`]: configuration.userLabel,
      [`SceneNumberOfStates${scene}`]: configuration.numberOfStates,
      [`SceneState${scene}`]: configuration.activeState,
      [`Module${scene}`]: configuration.module,
      [`Operation${scene}`]: configuration.operation,
    };
    if (configuration.mode === 2) {
      writeSceneState(values, scene, '', configuration.a);
      if (configuration.numberOfStates === 2) writeSceneState(values, scene, 'State2', configuration.b);
    }
    if (await this.currentRigId() !== rigId) return false;
    try {
      if (!(await this.putProperties(path, values))) throw new PrimeRemoteError(`Prime rejected the scene write on switch ${scene}`);
    } catch (error) {
      if (setupStarted) {
        const restored = await rollbackSetup().catch(() => false);
        if (!restored) throw new PrimeRemoteError(`${error.message}; original switch ${scene} assignment could not be confirmed after rollback`);
        throw new PrimeRemoteError(`${error.message}; original switch ${scene} assignment was restored`);
      }
      throw error;
    }
    return (await this.currentRigId()) === rigId;
  }

  async setEffectState(slotNumber, desiredState, expectedRigId) {
    if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 14) throw new PrimeRemoteError('Effect slot must be 1 through 14');
    if (!['ON', 'OFF'].includes(desiredState)) throw new PrimeRemoteError('Effect state must be ON or OFF');
    const snapshot = await this.readEffects();
    if (!expectedRigId || snapshot.rigId !== expectedRigId) throw new PrimeRemoteError('Active rig changed before the effect command; sync again');
    const slot = snapshot.slots[slotNumber - 1];
    if (!slot?.name || !['ON', 'OFF'].includes(slot.state) || slot.evidence !== 'CONFIRMED') {
      throw new PrimeRemoteError(`Effect slot ${slotNumber} is not a confirmed populated slot`);
    }
    if (slot.state === desiredState) return { slot, snapshot, changed: false };

    const path = `/Evil/Engine/Patch/${encodeURIComponent(slot.name.replaceAll(' ', '_')).replaceAll('%2F', '/')}`;
    const properties = await this.properties(path);
    const control = effectControlProperty(properties);
    if (!control) throw new PrimeRemoteError(`${slot.name} exposes no unambiguous on/off property; no change was sent`);
    if (await this.currentRigId() !== expectedRigId) throw new PrimeRemoteError('Active rig changed before the effect command; no change was sent');
    await this.putProperties(path, { [control.key]: control.bypass ? desiredState === 'OFF' : desiredState === 'ON' });

    let actual = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
      if (await this.currentRigId() !== expectedRigId) throw new PrimeRemoteError('Active rig changed while the effect state was being verified');
      const readback = await this.readEffects();
      actual = readback.slots[slotNumber - 1];
      if (readback.rigId !== expectedRigId) throw new PrimeRemoteError('Active rig changed while the effect state was being verified');
      if (actual?.evidence === 'CONFIRMED' && actual.state === desiredState) {
        return { slot: actual, snapshot: readback, changed: true };
      }
    }
    throw new PrimeRemoteError(`Requested ${slot.name} ${desiredState.toLowerCase()}, but readback is ${actual?.state?.toLowerCase() ?? 'unavailable'}; check the pedal before trying again`);
  }

  async activateSceneState(switchNumber, side, expectedRigId) {
    if (!Number.isInteger(switchNumber) || switchNumber < 1 || switchNumber > 8) throw new PrimeRemoteError('Footswitch must be 1 through 8');
    if (!['A', 'B'].includes(side)) throw new PrimeRemoteError('Scene state must be A or B');
    const connection = await this.connect();
    const rigId = expectedRigId || connection.rigId;
    if (connection.rigId !== rigId) throw new PrimeRemoteError('Active rig changed before scene activation');
    const path = '/Evil/Engine/FootSwitch';
    let observed = await this.properties(path);
    const mode = numberValue(observed[`ModeNew${switchNumber}`], 0);
    const count = numberValue(observed[`SceneNumberOfStates${switchNumber}`], 1);
    if (mode !== 2) throw new PrimeRemoteError(`Switch ${switchNumber} is not configured as a scene switch`);
    if (side === 'B' && count !== 2) throw new PrimeRemoteError(`Switch ${switchNumber} does not have a state B`);
    if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed before scene activation; no command was sent');
    const targetState = side === 'A' ? 0 : 1;
    const activeSwitches = (snapshot) => Array.from({ length: 8 }, (_, index) => index + 1)
      .filter((number) => snapshot[`SceneActive${number}`] === true);
    const isConfirmed = (snapshot) => {
      const stateMatches = numberValue(snapshot[`SceneState${switchNumber}`], -1) === targetState;
      const last = numberValue(snapshot.LastScene, -1);
      const lastSide = numberValue(snapshot.LastSceneState, -1);
      const active = activeSwitches(snapshot);
      const lastMatches = last === switchNumber - 1 && lastSide === targetState;
      const activeMatches = last < 0 && active.length === 1 && active[0] === switchNumber;
      return stateMatches && (lastMatches || activeMatches);
    };
    const confirmedResult = (snapshot) => {
      const last = numberValue(snapshot.LastScene, -1);
      const lastSide = numberValue(snapshot.LastSceneState, -1);
      return {
        switchNumber,
        side,
        rigId,
        confirmed: true,
        evidence: last < 0 ? 'scene-active-and-state-readback' : 'last-scene-and-state-readback',
        ...(last < 0 ? {} : { lastScene: { switchNumber: last + 1, side: lastSide === 0 ? 'A' : 'B' } }),
      };
    };
    const unconfirmedResult = (snapshot, message = null) => ({
      switchNumber,
      side,
      rigId,
      confirmed: false,
      stateReadback: numberValue(snapshot[`SceneState${switchNumber}`], -1) === targetState,
      activeReadback: activeSwitches(snapshot).includes(switchNumber),
      message: message || `Prime read back scene selection state=${numberValue(snapshot[`SceneState${switchNumber}`], -1)}, active=${String(snapshot[`SceneActive${switchNumber}`])}, lastScene=${numberValue(snapshot.LastScene, -1)}, lastState=${numberValue(snapshot.LastSceneState, -1)}; execution is unconfirmed.`,
    });
    if (isConfirmed(observed)) {
      return confirmedResult(observed);
    }

    const activateOnce = async () => {
      const beforeLast = numberValue(observed.LastScene, -1);
      const beforeLastState = numberValue(observed.LastSceneState, -1);
      if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed before scene activation; no press was sent');
      if (!(await this.putProperties(path, { [`SceneActive${switchNumber}`]: false }))) {
        throw new PrimeRemoteError('Prime rejected the scene release; no activation was sent');
      }
      for (let attempt = 0; attempt < 10; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
        if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed while releasing the scene switch');
        observed = await this.properties(path);
        if (observed[`SceneActive${switchNumber}`] === false) break;
      }
      if (observed[`SceneActive${switchNumber}`] !== false) {
        return { result: unconfirmedResult(observed, `Prime did not confirm release of switch ${switchNumber}; no activation was sent.`) };
      }

      if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed before scene activation; no press was sent');
      if (!(await this.putProperties(path, { [`SceneActive${switchNumber}`]: true }))) {
        throw new PrimeRemoteError('Prime rejected the scene activation; readback is unconfirmed');
      }
      for (let attempt = 0; attempt < 20; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
        if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed during scene activation');
        observed = await this.properties(path);
        if (isConfirmed(observed)) return confirmedResult(observed);
        const last = numberValue(observed.LastScene, -1);
        const lastSide = numberValue(observed.LastSceneState, -1);
        const positionChanged = last !== beforeLast || lastSide !== beforeLastState;
        if (positionChanged && last >= 0 && last !== switchNumber - 1) {
          return { result: unconfirmedResult(observed, `Prime activated unexpected scene ${last + 1}${numberValue(observed.LastSceneState, -1) === 0 ? 'A' : 'B'} while requesting switch ${switchNumber}${side}. No further command was sent.`) };
        }
        if (last === switchNumber - 1 && observed[`SceneActive${switchNumber}`] === true) break;
        if (last < 0 && activeSwitches(observed).length === 1 && activeSwitches(observed)[0] === switchNumber) break;
      }
      const selectedScene = numberValue(observed.LastScene, -1) === switchNumber - 1
        || (numberValue(observed.LastScene, -1) < 0 && activeSwitches(observed).length === 1 && activeSwitches(observed)[0] === switchNumber);
      if (!selectedScene) return { result: unconfirmedResult(observed, `Prime did not confirm activation of switch ${switchNumber}; no scene-side change was sent.`) };
      return { selected: true };
    };

    const selectRequestedSide = async () => {
      if (numberValue(observed[`SceneState${switchNumber}`], -1) !== targetState) {
        if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed before selecting the requested scene side');
        if (!(await this.putProperties(path, { [`SceneState${switchNumber}`]: targetState }))) {
          throw new PrimeRemoteError('Prime rejected the requested scene side; scene activation is unconfirmed');
        }
        for (let attempt = 0; attempt < 10; attempt++) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
          if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed while selecting the requested scene side');
          observed = await this.properties(path);
          if (isConfirmed(observed)) return true;
        }
      }
      return isConfirmed(observed);
    };

    if (observed[`SceneActive${switchNumber}`] === true) {
      if (await selectRequestedSide()) return confirmedResult(observed);
    }

    const firstActivation = await activateOnce();
    if (firstActivation.result) return firstActivation.result;
    if (isConfirmed(observed)) return confirmedResult(observed);
    if (!firstActivation.selected) return unconfirmedResult(observed);
    if (await selectRequestedSide()) return confirmedResult(observed);

    // The selected switch and requested side were both read back before this
    // single follow-up activation. Never retry again without fresh evidence.
    const secondActivation = await activateOnce();
    if (secondActivation.result) return secondActivation.result;
    if (isConfirmed(observed)) return confirmedResult(observed);
    return unconfirmedResult(observed);
  }

  async pressFootswitch(switchNumber, expectedRigId) {
    if (!Number.isInteger(switchNumber) || switchNumber < 1 || switchNumber > 8) throw new PrimeRemoteError('Footswitch must be 1 through 8');
    const connection = await this.connect();
    const rigId = expectedRigId || connection.rigId;
    if (connection.rigId !== rigId) throw new PrimeRemoteError('Active rig changed before footswitch press');
    const path = '/Evil/Engine/FootSwitch';
    const before = await this.properties(path);
    const mode = numberValue(before[`ModeNew${switchNumber}`], 0);
    if (mode !== 2) throw new PrimeRemoteError(`Switch ${switchNumber} is assigned to ${stringValue(before[`Module${switchNumber}`]) || 'an effect'}, not a scene`);
    const stateCount = numberValue(before[`SceneNumberOfStates${switchNumber}`], 1);
    if (![1, 2].includes(stateCount)) throw new PrimeRemoteError(`Switch ${switchNumber} has an unsupported state count`);
    if (await this.currentRigId() !== rigId) throw new PrimeRemoteError('Active rig changed before footswitch press; no command was sent');
    const lastScene = numberValue(before.LastScene, -1);
    const lastState = numberValue(before.LastSceneState, -1);
    const storedState = numberValue(before[`SceneState${switchNumber}`], 0);
    const currentState = lastScene === switchNumber - 1 && (lastState === 0 || lastState === 1)
      ? lastState
      : storedState;
    const sameSceneActive = lastScene === switchNumber - 1
      ? lastState === currentState
      : lastScene < 0 && before[`SceneActive${switchNumber}`] === true;
    const targetState = stateCount === 2 && sameSceneActive ? (currentState === 0 ? 1 : 0) : storedState;
    const side = stateCount === 2 && targetState === 1 ? 'B' : 'A';
    return this.activateSceneState(switchNumber, side, rigId);
  }

  async saveRig() {
    const rigId = await this.currentRigId();
    if (!rigId) return false;
    const result = await this.callMethod('/Evil/API/Rigs', 'saveRig', []);
    return result !== false && (await this.currentRigId()) === rigId;
  }
}

function readSceneState(properties, scene, second, required) {
  const blocks = Array.from({ length: 14 }, (_, index) => {
    const slot = index + 1;
    const modeKey = second ? `State2Scene${scene}_${slot}_Mode` : `Scene${scene}_${slot}_Mode`;
    const effectKey = second ? `State2Scene${scene}_${slot}_Effect` : `Scene${scene}_${slot}_Effect`;
    const presetKey = second ? `State2Scene${scene}Slot${slot}Preset` : `Scene${scene}Slot${slot}Preset`;
    const mode = numberValue(properties[modeKey], 0);
    if (![0, 1, 2].includes(mode)) throw new PrimeRemoteError(`Prime reported unsupported mode ${modeKey}=${mode}`);
    if (required && !(effectKey in properties)) throw new PrimeRemoteError(`Prime scene read is missing ${effectKey}`);
    if (required && !(modeKey in properties)) throw new PrimeRemoteError(`Prime scene read is missing ${modeKey}`);
    return {
      slot,
      blockId: stringValue(properties[effectKey]) || 'Empty Slot',
      presetId: cleanOptional(properties[presetKey]),
      mode,
    };
  });
  const requiredInt = (key) => {
    if (required && !(key in properties)) throw new PrimeRemoteError(`Prime scene read is missing ${key}`);
    return numberValue(properties[key], 0);
  };
  const requiredString = (key) => {
    if (required && !(key in properties)) throw new PrimeRemoteError(`Prime scene read is missing ${key}`);
    return cleanOptional(properties[key]);
  };
  return {
    label: stringValue(properties[`UserFootSwitchText${scene}`]),
    blocks,
    midiActions: [],
    midiOutPresetName: requiredString(second ? `State2SceneMIDIOut${scene}` : `SceneMIDIOut${scene}`),
    macroColour: requiredInt(second ? `State2MacroColour${scene}` : `MacroColour${scene}`),
    doubleSwitch: requiredInt(second ? `State2SceneDoubleSwitch${scene}` : `SceneDoubleSwitch${scene}`),
    pathSwitch: requiredInt(second ? `State2ScenePathSwitch${scene}` : `ScenePathSwitch${scene}`),
  };
}

function writeSceneState(values, scene, prefix, state) {
  const key = (suffix) => `${prefix}${suffix}${scene}`;
  values[key('SceneMIDIOut')] = state.midiOutPresetName ?? '--';
  values[key('MacroColour')] = state.macroColour;
  values[key('SceneDoubleSwitch')] = state.doubleSwitch;
  values[key('ScenePathSwitch')] = state.pathSwitch;
  for (const block of state.blocks) {
    const base = prefix ? `State2Scene${scene}_${block.slot}` : `Scene${scene}_${block.slot}`;
    values[`${base}_Mode`] = block.mode;
    const preset = prefix ? `State2Scene${scene}Slot${block.slot}Preset` : `Scene${scene}Slot${block.slot}Preset`;
    values[preset] = block.presetId ?? 'No Preset';
  }
}

function effectControlProperty(properties) {
  for (const key of ['Bypass', 'Bypassed', 'IsBypassed']) {
    if (typeof properties[key] === 'boolean') return { key, bypass: true };
  }
  const enabled = ['Enabled', 'Enable', 'On', 'Active'].filter((key) => typeof properties[key] === 'boolean');
  return enabled.length === 1 ? { key: enabled[0], bypass: false } : null;
}

function readEffectState(properties) {
  const control = effectControlProperty(properties);
  if (!control) return { state: 'UNKNOWN', evidence: 'UNKNOWN' };
  const value = properties[control.key];
  return { state: control.bypass ? (value ? 'OFF' : 'ON') : (value ? 'ON' : 'OFF'), evidence: 'CONFIRMED' };
}

export function effectActionFor(state) {
  if (state === 'ON') return { desiredState: 'OFF', label: 'Turn off', tone: 'off' };
  if (state === 'OFF') return { desiredState: 'ON', label: 'Turn on', tone: 'on' };
  return null;
}

function normalizeBlockName(value) {
  return String(value ?? '').replaceAll('_', ' ').trim().replace(/\s+/g, ' ');
}

export function detectEffectSwitchTargets(effects) {
  const populated = (effects?.slots ?? [])
    .filter((slot) => slot && slot.state !== 'EMPTY' && slot.name && !/^empty(?: slot)?$/i.test(slot.name))
    .sort((left, right) => left.number - right.number);
  const acousticSim = populated.find((slot) => /^acoust(?:ic)?\s*sim$/i.test(normalizeBlockName(slot.name)));
  const firstDistortion = populated.find((slot) => /dist/i.test(normalizeBlockName(slot.name)));
  if (!acousticSim) throw new PrimeRemoteError('Acoust Sim is not present in the active rig');
  if (!firstDistortion) throw new PrimeRemoteError('No distortion pedal is present in the active rig');
  return {
    acousticSim: { slot: acousticSim.number, name: acousticSim.name },
    firstDistortion: { slot: firstDistortion.number, name: firstDistortion.name },
  };
}

function comparableSwitch(configuration) {
  if (!configuration) return configuration;
  const { activeState, a, b, ...stable } = configuration;
  return stable.mode === 2 ? { ...stable, activeState, a, b } : stable;
}

export function equalSceneSwitch(left, right) {
  return stableStringify(comparableSwitch(left)) === stableStringify(comparableSwitch(right));
}

export function equalSceneSnapshot(left, right) {
  if (!left || !right || left.rigId !== right.rigId || left.firmware !== right.firmware) return false;
  const switchNumbers = new Set([...Object.keys(left.switches ?? {}), ...Object.keys(right.switches ?? {})]);
  return [...switchNumbers].every((number) => equalSceneSwitch(left.switches[number], right.switches[number]));
}

export function sceneSnapshotMismatch(expected, actual) {
  if (!expected || !actual) return 'snapshot unavailable';
  if (expected.rigId !== actual.rigId) return `rig ID expected ${expected.rigId}, received ${actual.rigId}`;
  if (expected.firmware !== actual.firmware) return `firmware expected ${expected.firmware}, received ${actual.firmware}`;
  for (let number = 1; number <= 8; number++) {
    const expectedSwitch = comparableSwitch(expected.switches?.[number]);
    const actualSwitch = comparableSwitch(actual.switches?.[number]);
    if (stableStringify(expectedSwitch) === stableStringify(actualSwitch)) continue;
    const keys = new Set([...Object.keys(expectedSwitch ?? {}), ...Object.keys(actualSwitch ?? {})]);
    for (const key of keys) {
      if (stableStringify(expectedSwitch?.[key]) !== stableStringify(actualSwitch?.[key])) {
        return `switch ${number} ${key} expected ${JSON.stringify(expectedSwitch?.[key])}, received ${JSON.stringify(actualSwitch?.[key])}`;
      }
    }
  }
  return 'scene snapshot differed';
}

export function changedSceneSwitches(before, after) {
  return Array.from({ length: 8 }, (_, index) => index + 1)
    .filter((number) => !equalSceneSwitch(before.switches[number], after.switches[number]));
}

export function detectPitchSlots(snapshot, effects = null) {
  if (!snapshot || Object.keys(snapshot.switches ?? {}).length !== 8) throw new Error('A complete eight-switch snapshot is required');
  if (Array.isArray(effects?.slots)) {
    const findEffect = (name) => {
      const matches = effects.slots.filter((slot) => normalizeBlockName(slot.name).toLowerCase() === name.toLowerCase());
      if (matches.length !== 1) throw new Error(`${name} must appear exactly once in the active effect chain`);
      return matches[0].number;
    };
    const dropTuneSlot = findEffect('Drop Tune');
    const upTuneSlot = findEffect('Up Tune');
    if (dropTuneSlot === upTuneSlot) throw new Error('Drop Tune and Up Tune must occupy separate effect slots');
    return { dropTuneSlot, upTuneSlot };
  }
  const findSlot = (expectedName) => {
    const slots = [];
    for (const scene of PITCH_SCENE_SWITCHES) {
      const configuration = snapshot.switches[scene];
      for (const state of [configuration.a, configuration.b]) {
        const matches = state.blocks.filter((block) => normalizeBlockName(block.blockId).toLowerCase() === expectedName.toLowerCase());
        if (matches.length !== 1) throw new Error(`${expectedName} must appear exactly once in both states of switch ${scene}`);
        slots.push(matches[0].slot);
      }
    }
    if (new Set(slots).size !== 1) throw new Error(`${expectedName} moves between effect slots across scenes`);
    return slots[0];
  };
  const dropTuneSlot = findSlot('Drop Tune');
  const upTuneSlot = findSlot('Up Tune');
  if (dropTuneSlot === upTuneSlot) throw new Error('Drop Tune and Up Tune must occupy separate effect slots');
  return { dropTuneSlot, upTuneSlot };
}

export function buildOverwrite(snapshot, playingRoot, effectTargets) {
  const { dropTuneSlot, upTuneSlot } = detectPitchSlots(snapshot);
  const root = NOTE_VALUES.get(String(playingRoot ?? '').replace('♯', '#'));
  if (root === undefined) throw new Error('Choose a valid playing root');
  if (!effectTargets?.acousticSim?.name || !effectTargets?.firstDistortion?.name) {
    throw new Error('Read Acoust Sim and the first distortion pedal from the active rig before preparing switches 4 and 8');
  }
  const noteName = (offset) => NOTE_NAMES[((root + offset) % 12 + 12) % 12];
  const switches = { ...snapshot.switches };
  for (let pairIndex = 0; pairIndex < PITCH_SCENE_SWITCHES.length; pairIndex++) {
    const scene = PITCH_SCENE_SWITCHES[pairIndex];
    const current = snapshot.switches[scene];
    const firstOffset = -5 + pairIndex * 2;
    const label = `${noteName(firstOffset)}/${noteName(firstOffset + 1)}`;
    const configure = (state, offset) => {
      return {
        ...state,
        blocks: state.blocks.map((block) => {
          if (block.slot === dropTuneSlot) return {
            ...block,
            presetId: offset < 0 ? `+ Down ${-offset}` : block.presetId,
            mode: offset < 0 ? 1 : 2,
          };
          if (block.slot === upTuneSlot) return {
            ...block,
            presetId: offset > 0 ? `+ Up ${offset}` : block.presetId,
            mode: offset > 0 ? 1 : 2,
          };
          return { ...block, mode: 0 };
        }),
      };
    };
    switches[scene] = {
      ...current,
      userLabel: label,
      mode: 2,
      numberOfStates: 2,
      activeState: 0,
      a: { ...configure(current.a, firstOffset), label, macroColour: 1 },
      b: { ...configure(current.b, firstOffset + 1), label, macroColour: 2 },
    };
  }
  for (const [number, effect] of [[4, effectTargets.acousticSim], [8, effectTargets.firstDistortion]]) {
    switches[number] = {
      ...snapshot.switches[number],
      userLabel: effect.name,
      mode: 0,
      module: effect.name,
      operation: 'On',
      numberOfStates: 1,
    };
  }
  return { ...snapshot, switches };
}
