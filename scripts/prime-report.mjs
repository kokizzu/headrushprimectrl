import { PrimeRemoteClient, normalizeHost } from '../web/prime-api.mjs';

const rawHost = process.argv[2] || process.env.PRIME_HOST || 'headrushprime.local';
let host;
try {
  host = normalizeHost(rawHost);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const client = new PrimeRemoteClient(host);
try {
  const connection = await client.connect();
  console.log(`Connected: ${connection.deviceName}`);
  console.log(`Firmware: ${connection.firmware || 'not reported'}`);
  console.log(`Active rig: ${connection.rigName}`);
  const lastScene = await client.lastScenePosition();
  console.log(`Scene feedback: ${lastScene ? `${lastScene.scene}${lastScene.side}` : 'unavailable'}`);

  let effectSnapshot = null;
  try {
    effectSnapshot = await client.readEffects();
    const confirmed = effectSnapshot.slots.filter((slot) => slot.evidence === 'CONFIRMED').length;
    console.log(`Effect sync: ${confirmed}/14 confirmed`);
    for (const slot of effectSnapshot.slots) {
      console.log(`${String(slot.number).padStart(2, '0')} · ${slot.name ?? 'unread'} · ${slot.state.toLowerCase()}`);
    }
  } catch (error) {
    console.log(`Effect sync unavailable: ${error.message}`);
  }

  try {
    const scenes = await client.readScenes();
    console.log(`Scene read: eight switches read for ${scenes.rigName} (${scenes.firmware || 'unknown firmware'})`);
    const pitchSlots = effectSnapshot?.slots?.filter((slot) => /drop tune|up tune/i.test(slot.name ?? '')) ?? [];
    for (const slot of pitchSlots) {
      const blockPath = `/Evil/Engine/Patch/${slot.name.replaceAll(' ', '_')}`;
      const properties = await client.properties(blockPath).catch(() => ({}));
      const relevant = Object.fromEntries(Object.entries(properties).filter(([key]) => /preset|pitch|tune|semitone|shift/i.test(key)));
      console.log(`${slot.name} properties: ${JSON.stringify(Object.keys(relevant).length ? relevant : properties)}`);
    }
    if (pitchSlots.length) {
      for (let scene = 1; scene <= 6; scene++) {
        const configuration = scenes.switches[scene];
        console.log(`Switch ${scene} labels: scene=${JSON.stringify(configuration.userLabel)} A=${JSON.stringify(configuration.a.label)} B=${JSON.stringify(configuration.b.label)} states=${configuration.numberOfStates} active=${configuration.activeState}`);
        const states = ['a', 'b'].map((side) => {
          const blocks = pitchSlots.map((slot) => {
            const assignment = configuration[side].blocks.find((block) => block.slot === slot.number);
            return `${slot.name}=${assignment?.blockId ?? 'missing'}/${assignment?.presetId ?? 'no preset'} (mode ${assignment?.mode ?? '?'})`;
          });
          return `${side.toUpperCase()}: ${blocks.join(', ')}`;
        });
        console.log(`Switch ${scene} · ${states.join(' · ')}`);
      }
    }
  } catch (error) {
    console.log(`Scene read unavailable: ${error.message}`);
  }
} catch (error) {
  console.error(`Prime connection failed at ${host}: ${error.message}`);
  process.exit(1);
}
