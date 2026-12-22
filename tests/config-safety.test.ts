// The settings file (config.json) must never be overwritten with empty defaults
// because it couldn't be read. Each test starts a fresh copy of the backend.
import { expect, test } from 'bun:test';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SAVED = JSON.stringify({
  enabled: true, loadCoreModes: true, sortMode: 'group', framing: 'My framing\n{{modes}}',
  modeOverrides: { Mine: { description: 'My mode.', group: 'Misc' } },
  chatStates: {}, presets: { P: { name: 'P', modes: ['Mine'] } }, presetBlocks: {},
});

let copy = 0;
async function start(initial: Record<string, string>, readFails = false) {
  const files = new Map(Object.entries(initial));
  const toasts: string[] = [];
  const sent: any[] = [];
  const disk = { readFails, crashDuringWrite: false };
  let onMessage: any;
  const toast = (m: string) => { toasts.push(m); };
  const write = (path: string, text: string) => {
    if (disk.crashDuringWrite) { files.set(path, ''); throw new Error('crashed'); }
    files.set(path, text);
  };
  (globalThis as any).spindle = {
    storage: {
      async read(path: string) {
        if (disk.readFails && path === 'config.json') throw new Error('read failed');
        if (!files.has(path)) throw new Error('File not found');
        return files.get(path)!;
      },
      async exists(path: string) { return files.has(path); },
      async write(path: string, text: string) { write(path, text); },
      async setJson(path: string, value: unknown) { write(path, JSON.stringify(value)); },
      async move(from: string, to: string) { files.set(to, files.get(from)!); files.delete(from); },
    },
    chats: { async getActive() { return null; }, async get() { return null; }, async list() { return { data: [], total: 0 }; } },
    presets: { async get() { return null; }, async list() { return { data: [], total: 0 }; } },
    toast: { info: toast, success: toast, warning: toast, error: toast },
    log: { info() {}, warn() {}, error() {} },
    permissions: { onDenied() {} },
    on() {}, registerMacro() {},
    onFrontendMessage(h: any) { onMessage = h; },
    sendToFrontend(p: any) { sent.push(p); },
  };
  await import(`../src/backend?copy=${++copy}`);
  await sleep(30);
  return {
    files, toasts, sent, disk,
    config: () => JSON.parse(files.get('config.json')!),
    send: async (payload: any) => { await onMessage(payload, 'u1'); await sleep(5); },
  };
}

test('settings that cannot be read are left alone, and load on the next try', async () => {
  const app = await start({ 'config.json': SAVED }, true);
  await app.send({ type: 'update_settings', sortMode: 'flat' });
  expect(app.files.get('config.json')).toBe(SAVED);
  expect(app.toasts.some((t) => /couldn't read your saved settings/.test(t))).toBe(true);

  app.disk.readFails = false;
  await app.send({ type: 'update_settings', sortMode: 'flat' });
  // Settings from before 1.5.0 have no labelRules; it is added, switched off.
  expect(app.config()).toEqual({ ...JSON.parse(SAVED), sortMode: 'flat', labelRules: false });
});

test('a damaged settings file is kept as a copy', async () => {
  const app = await start({ 'config.json': SAVED.slice(0, 120) });
  await app.send({ type: 'update_settings', sortMode: 'flat' });
  const kept = [...app.files.keys()].filter((f) => f.startsWith('config.damaged-'));
  expect(kept.map((f) => app.files.get(f))).toEqual([SAVED.slice(0, 120)]);
  expect(app.config().sortMode).toBe('flat');
});

test('a crash during a save leaves the previous settings whole', async () => {
  const app = await start({ 'config.json': SAVED });
  app.disk.crashDuringWrite = true;
  await app.send({ type: 'update_settings', sortMode: 'flat' });
  expect(app.files.get('config.json')).toBe(SAVED);
});

test('a first run with no settings file starts and saves normally', async () => {
  const app = await start({});
  await app.send({ type: 'update_settings', sortMode: 'flat' });
  expect(app.config().sortMode).toBe('flat');
  expect(app.toasts).toEqual([]);
});
