// Runs the real backend against an in-memory stand-in for Lumiverse's
// extension API (only the calls Mode Toggles uses), and drives it the way the
// drawer and Lumiverse do.
import { beforeAll, describe, expect, test } from 'bun:test';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(20);

type Block = { id: string; name: string; content: string; enabled: boolean; marker: string | null; sealed?: boolean; sealedKey?: string; stashId?: string };

const files = new Map<string, string>();
const chats = new Map<string, Record<string, unknown>>();
const presets = new Map<string, { id: string; name: string; blocks: Block[]; revision: number }>();
const listeners = new Map<string, (payload: any, userId?: string) => void>();
const sent: any[] = [];
const toasts: string[] = [];
let frontendHandler: (payload: any, userId?: string) => Promise<void>;
let macroHandler: (ctx: any) => Promise<string>;
let activeChat: string | null = 'c1';

function emit(event: string, payload: any) {
  listeners.get(event)?.(payload, 'u1');
}

const spindle = {
  storage: {
    async setJson(path: string, value: unknown) { files.set(path, JSON.stringify(value)); },
    async exists(path: string) { return files.has(path); },
    async move(from: string, to: string) { files.set(to, files.get(from)!); files.delete(from); },
    async read(path: string) {
      if (!files.has(path)) throw new Error('missing');
      return files.get(path)!;
    },
  },
  chats: {
    async get(id: string) {
      const m = chats.get(id);
      return m ? { id, character_id: 'ch', name: id, metadata: { ...m }, created_at: 0, updated_at: 0 } : null;
    },
    async getActive() { return activeChat ? spindle.chats.get(activeChat) : null; },
    async update(id: string, input: { metadata: Record<string, unknown> }) {
      if (!chats.has(id)) throw new Error('Chat not found');
      chats.set(id, { ...input.metadata });
      emit('CHAT_CHANGED', { chat: { id } });
      return spindle.chats.get(id);
    },
    // Like Lumiverse: replace only if the stored metadata still equals expected_metadata.
    async compareAndSetMetadata(id: string, input: { expected_metadata: unknown; metadata: Record<string, unknown> }) {
      const current = chats.get(id);
      if (!current) return null;
      if (JSON.stringify(current) !== JSON.stringify(input.expected_metadata)) return null;
      return spindle.chats.update(id, { metadata: input.metadata });
    },
    async list({ limit, offset }: { limit: number; offset: number }) {
      const all = Array.from(chats.entries()).map(([id, metadata]) => ({ id, metadata: { ...metadata } }));
      return { data: all.slice(offset, offset + limit), total: all.length };
    },
  },
  presets: {
    // Like Lumiverse: the preset as stored (every field kept), saved only at
    // the expected cache_revision, PRESET_CHANGED after every save.
    async get(presetId: string) {
      const p = presets.get(presetId);
      return p ? { id: p.id, name: p.name, prompt_order: JSON.parse(JSON.stringify(p.blocks)), metadata: {}, cache_revision: p.revision } : null;
    },
    async update(presetId: string, input: { prompt_order?: Block[]; expected_cache_revision?: number }) {
      const p = presets.get(presetId);
      if (!p) throw new Error('Preset not found');
      if (input.expected_cache_revision === undefined) throw new Error('Preset revision is required for preset updates');
      if (input.expected_cache_revision !== p.revision) {
        throw Object.assign(new Error(`Preset ${presetId} changed since revision ${input.expected_cache_revision}; current revision is ${p.revision}`), { code: 'PRESET_REVISION_CONFLICT' });
      }
      if (input.prompt_order) p.blocks = JSON.parse(JSON.stringify(input.prompt_order));
      p.revision++;
      setTimeout(() => emit('PRESET_CHANGED', { id: presetId }), 0);
      return { id: p.id };
    },
    async getActive(chatId?: string) {
      if (chatId === 'c1') return { preset_id: 'p-view', source: 'chat', source_id: 'c1', block_states: { 'v-main': false } };
      return { preset_id: chatId === 'c2' ? 'p-view' : null, source: 'none', source_id: null, block_states: {} };
    },
    async list() {
      const data = Array.from(presets.values()).map((p) => ({ id: p.id, name: p.name }));
      return { data, total: data.length };
    },
  },
  registerMacro(def: any) { macroHandler = def.handler; },
  on(event: string, handler: any) { listeners.set(event, handler); return () => {}; },
  onFrontendMessage(handler: any) { frontendHandler = handler; },
  sendToFrontend(payload: any) { sent.push(payload); },
  toast: {
    info: (m: string) => toasts.push(m), success: (m: string) => toasts.push(m),
    warning: (m: string) => toasts.push(m), error: (m: string) => toasts.push(m),
  },
  log: { info() {}, warn() {}, error() {} },
  permissions: { onDenied() {} },
};

async function send(payload: any) {
  await frontendHandler({ chatId: activeChat, ...payload }, 'u1');
  await settle();
}
const lastState = () => [...sent].reverse().find((p) => p.type === 'state_update');
const config = () => JSON.parse(files.get('config.json') ?? '{}');

beforeAll(async () => {
  // A 1.1.0 config: old per-chat states for c1 (exists), c2 (exists) and
  // gone (deleted chat), plus the removed position settings.
  files.set('config.json', JSON.stringify({
    enabled: true, loadCoreModes: true, sortMode: 'group',
    modeOverrides: {
      'Power 0: Rules': { description: 'Rules for {{user}}.', group: 'Powers' },
      'Power 1: Flight': { description: 'Can fly.', group: 'Powers' },
      'Old Name': { description: 'Renamed later.', group: 'Misc' },
    },
    chatStates: {
      c1: { 'Power 0: Rules': { status: 'ON' } },
      c2: { 'Old Name': { status: 'ON' } },
      gone: { 'Power 1: Flight': { status: 'ON' } },
    },
    presets: {},
    placement: 'top', depth: 2, framing: '[Setting rules]\n{{modes}}',
  }));
  chats.set('c1', { chat_variables: { mood: 'calm' } });
  chats.set('c2', {});
  presets.set('p1', {
    id: 'p1', name: 'Any Preset', revision: 1,
    blocks: [
      { id: 'b-main', name: 'Main Instructions', content: 'Be a narrator.', enabled: true, marker: null },
      { id: 'b-hist', name: 'Chat History', content: '', enabled: true, marker: 'chat_history' },
    ],
  });
  presets.set('p-hub', {
    id: 'p-hub', name: 'Hub Preset', revision: 1,
    blocks: [
      { id: 's-main', name: 'Main', content: 'Open text.', enabled: true, marker: 'main_prompt' },
      { id: 's-seal', name: 'Sealed', content: '', enabled: true, marker: null, sealed: true, sealedKey: 'k1' },
      { id: 's-stash', name: 'Shared', content: 'Shared text.', enabled: true, marker: null, stashId: 'st1' },
    ],
  });
  (globalThis as any).spindle = spindle;
  await import('../src/backend');
  await sleep(50);
});

describe('moving per-chat modes out of config.json', () => {
  test('old entries are moved into their chats, and the deleted chat is dropped', () => {
    expect(chats.get('c1')).toEqual({ chat_variables: { mood: 'calm' }, mode_toggles: ['Power 0: Rules'] });
    expect(chats.get('c2')).toEqual({ mode_toggles: ['Old Name'] });
    expect(config().chatStates).toEqual({});
  });
  test('the removed 1.1.0 position settings are gone from config.json', () => {
    expect(config().placement).toBeUndefined();
    expect(config().depth).toBeUndefined();
    expect(config().framing).toBe('[Setting rules]\n{{modes}}');
  });
});

describe('toggling', () => {
  test('writes only to the chat, not config.json', async () => {
    const before = files.get('config.json');
    await send({ type: 'toggle_mode', modeName: 'Power 1: Flight' });
    expect(chats.get('c1')!.mode_toggles).toEqual(['Power 0: Rules', 'Power 1: Flight']);
    expect(chats.get('c1')!.chat_variables).toEqual({ mood: 'calm' });
    expect(files.get('config.json')).toBe(before);
  });
  test('the drawer sees the chat\'s modes', () => {
    const on = lastState().modes.filter((m: any) => m.status === 'ON').map((m: any) => m.name);
    expect(on.sort()).toEqual(['Power 0: Rules', 'Power 1: Flight']);
  });
});

describe('{{modes}}', () => {
  test('outputs the chat\'s modes inside the framing', async () => {
    expect(await macroHandler({ chatId: 'c1' })).toBe('[Setting rules]\nRules for {{user}}. Can fly.');
  });
  test('each chat gets its own modes', async () => {
    expect(await macroHandler({ chatId: 'c2' })).toBe('[Setting rules]\nRenamed later.');
  });
  test('a chat with no modes gets nothing', async () => {
    chats.set('c3', {});
    expect(await macroHandler({ chatId: 'c3' })).toBe('');
  });
});

describe('labelled layout', () => {
  test('is off by default, and switches the text sent both ways', async () => {
    const before = await macroHandler({ chatId: 'c1' });
    await send({ type: 'update_settings', labelRules: true });
    expect(config().labelRules).toBe(true);
    const labelled = await macroHandler({ chatId: 'c1' });
    expect(labelled.startsWith('[Setting rules]\n## ')).toBe(true);
    await send({ type: 'request_preview' });
    expect([...sent].reverse().find((p) => p.type === 'preview').text).toBe(labelled);
    await send({ type: 'update_settings', labelRules: false });
    expect(await macroHandler({ chatId: 'c1' })).toBe(before);
  });
});

describe('keeping {{modes}} in a preset block', () => {
  test('only blocks that can hold text are offered', async () => {
    await send({ type: 'list_blocks', presetId: 'p1' });
    const list = [...sent].reverse().find((p) => p.type === 'blocks_list');
    expect(list.blocks.map((b: any) => b.id)).toEqual(['b-main']);
  });
  test('picking a block adds {{modes}} to its end', async () => {
    await send({ type: 'set_preset_block', presetId: 'p1', blockId: 'b-main', presetName: 'Any Preset' });
    expect(presets.get('p1')!.blocks[0].content).toBe('Be a narrator.\n\n{{modes}}');
    expect(config().presetBlocks).toEqual({
      p1: { blockId: 'b-main', blockName: 'Main Instructions', presetName: 'Any Preset' },
    });
    expect(lastState().presetBlocks).toEqual([{ presetId: 'p1', presetName: 'Any Preset', blockName: 'Main Instructions' }]);
  });
  test('the preset changing again does not add a second {{modes}}', async () => {
    emit('PRESET_CHANGED', { id: 'p1' });
    await settle();
    expect(presets.get('p1')!.blocks[0].content).toBe('Be a narrator.\n\n{{modes}}');
  });
  test('an update that overwrites the block (new id) gets {{modes}} back', async () => {
    const p = presets.get('p1')!;
    p.blocks[0] = { id: 'b-main-v2', name: 'Main Instructions', content: 'Be a narrator, v2.', enabled: true, marker: null };
    emit('PRESET_CHANGED', { id: 'p1' });
    await settle();
    expect(p.blocks[0].content).toBe('Be a narrator, v2.\n\n{{modes}}');
    expect(config().presetBlocks.p1.blockId).toBe('b-main-v2');
  });
  test('in a preset with sealed and shared blocks, sealed ones are offered and shared ones are not', async () => {
    await send({ type: 'list_blocks', presetId: 'p-hub' });
    const list = [...sent].reverse().find((p) => p.type === 'blocks_list');
    expect(list.blocks.map((b: any) => b.id)).toEqual(['s-main', 's-seal']);
  });
  test('editing it keeps the sealed and shared blocks exactly as stored', async () => {
    const before = JSON.parse(JSON.stringify(presets.get('p-hub')!.blocks));
    await send({ type: 'set_preset_block', presetId: 'p-hub', blockId: 's-main', presetName: 'Hub Preset' });
    const after = presets.get('p-hub')!.blocks;
    expect(after[0].content).toBe('Open text.\n\n{{modes}}');
    expect(after[1]).toEqual(before[1]);
    expect(after[2]).toEqual(before[2]);
    await send({ type: 'clear_preset_block', presetId: 'p-hub' });
    expect(presets.get('p-hub')!.blocks).toEqual(before);
  });
  test('a save by the user at the same moment is kept', async () => {
    const p = presets.get('p1')!;
    const realGet = spindle.presets.get;
    let once = true;
    (spindle.presets as any).get = async (id: string) => {
      const r = await realGet(id);
      if (once && id === 'p1') {
        once = false;
        // The user saves the preset right after Mode Toggles read it.
        p.blocks[1] = { ...p.blocks[1], name: 'Chat History (renamed)' };
        p.revision++;
      }
      return r;
    };
    try {
      p.blocks[0] = { ...p.blocks[0], content: 'Be a narrator, v3.' };
      p.revision++;
      emit('PRESET_CHANGED', { id: 'p1' });
      await settle();
    } finally {
      (spindle.presets as any).get = realGet;
    }
    expect(p.blocks[0].content).toBe('Be a narrator, v3.\n\n{{modes}}');
    expect(p.blocks[1].name).toBe('Chat History (renamed)');
  });
  test('removing the choice takes {{modes}} back out', async () => {
    await send({ type: 'clear_preset_block', presetId: 'p1' });
    expect(presets.get('p1')!.blocks[0].content).toBe('Be a narrator, v3.');
    expect(config().presetBlocks).toEqual({});
    emit('PRESET_CHANGED', { id: 'p1' });
    await settle();
    expect(presets.get('p1')!.blocks[0].content).toBe('Be a narrator, v3.');
  });
});

describe('what gets sent', () => {
  const preview = async (chatId: string) => {
    activeChat = chatId;
    await send({ type: 'request_preview' });
    activeChat = 'c1';
    return [...sent].reverse().find((p) => p.type === 'preview');
  };
  test('is the same text the macro returns, and says where it is in the preset', async () => {
    presets.set('p-view', {
      id: 'p-view', name: 'View Preset', revision: 1,
      blocks: [{ id: 'v-main', name: 'Main', content: 'Be a narrator. {{modes}}', enabled: true, marker: null }],
    });
    const p = await preview('c2');
    expect(p.text).toBe(await macroHandler({ chatId: 'c2' }));
    expect(p.text).not.toBe('');
    expect(p.preset).toEqual({ status: 'found', name: 'View Preset', on: [{ name: 'Main', count: 1, notes: [] }], off: [] });
    // c1's own choices switch that block off.
    expect((await preview('c1')).preset).toMatchObject({ on: [], off: ['Main'] });
    presets.delete('p-view');
  });
  test('a chat without a preset, and a Lumiverse that cannot tell', async () => {
    expect((await preview('c3')).preset).toEqual({ status: 'none' });
    const keep = (spindle.presets as any).getActive;
    (spindle.presets as any).getActive = undefined;
    expect((await preview('c1')).preset).toEqual({ status: 'unknown' });
    (spindle.presets as any).getActive = keep;
  });
});

describe('changes that touch every chat', () => {
  test('an import that renames a mode carries it over in every chat', async () => {
    await send({
      type: 'import_modes', mode: 'replace',
      text: 'New Name - Misc - Renamed later.',
    });
    expect(chats.get('c2')!.mode_toggles).toEqual(['New Name']);
  });
  test('Replace with a file holding part of a group leaves the rest of the group', async () => {
    const add = (text: string, extra = {}) => send({ type: 'import_modes', mode: 'add', text, ...extra });
    await add('Fog 0: How - Big - A.\nFog 1: Thin - Big - B.\nFog 2: Thick - Big - C.\nRain 1: Light - Big - D.\nLoose - Big - E.');
    await send({ type: 'toggle_mode', modeName: 'Fog 2: Thick' });
    await send({ type: 'toggle_mode', modeName: 'Loose' });
    const before = Object.keys(config().modeOverrides);
    const file = 'Fog 0: How - Big - A.\nFog 1: Thin - Big - B.\nSnow 1: Soft - Big - F.';
    await send({ type: 'import_preview', text: file });
    const report = [...sent].reverse().find((p) => p.type === 'import_preview').report;
    expect(report.removed).toEqual(['Fog 2: Thick']);
    expect(report.others).toEqual(['Rain 1: Light', 'Loose']);

    await send({ type: 'import_modes', mode: 'replace', text: file });
    expect(config().modeOverrides['Fog 2: Thick']).toBeUndefined();
    expect(config().modeOverrides['Rain 1: Light']).toBeDefined();
    expect(config().modeOverrides.Loose).toBeDefined();

    // Everything else in the group goes only when asked for, and comes back.
    await send({ type: 'restore_deleted_modes' });
    await send({ type: 'import_modes', mode: 'replace', deleteOthers: true, text: file });
    expect(Object.keys(config().modeOverrides).filter((n) => /Fog 2|Rain|Loose/.test(n))).toEqual([]);
    expect(chats.get('c1')!.mode_toggles).not.toContain('Loose');
    expect([...sent].reverse().find((p) => p.type === 'state_update').deletedModes).toBe(3);

    await send({ type: 'restore_deleted_modes' });
    expect(Object.keys(config().modeOverrides).filter((n) => n !== 'Snow 1: Soft')).toEqual(before);
    expect(config().modeOverrides.Loose).toEqual({ description: 'E.', group: 'Big' });
    expect(chats.get('c1')!.mode_toggles).toEqual(expect.arrayContaining(['Fog 2: Thick', 'Loose']));
    expect([...sent].reverse().find((p) => p.type === 'state_update').deletedModes).toBe(0);
    for (const n of ['Fog 0: How', 'Fog 1: Thin', 'Fog 2: Thick', 'Rain 1: Light', 'Loose', 'Snow 1: Soft']) await send({ type: 'delete_mode', name: n });
  });
  test('if the copy cannot be kept, Replace deletes nothing', async () => {
    await send({ type: 'import_modes', mode: 'add', text: 'Fog 1: Thin - Big - B.\nFog 2: Thick - Big - C.' });
    const before = JSON.stringify(config());
    const keep = spindle.storage.setJson;
    spindle.storage.setJson = async (path: string, value: unknown) => {
      if (path.startsWith('deleted-modes')) throw new Error('disk full');
      return keep(path, value);
    };
    await send({ type: 'import_modes', mode: 'replace', text: 'Fog 1: Thin - Big - Changed.' });
    spindle.storage.setJson = keep;
    expect(JSON.stringify(config())).toBe(before);
    for (const n of ['Fog 1: Thin', 'Fog 2: Thick']) await send({ type: 'delete_mode', name: n });
  });
  test('deleting a custom mode removes it from every chat', async () => {
    await send({ type: 'delete_mode', name: 'Power 1: Flight' });
    expect(chats.get('c1')!.mode_toggles).toEqual(['Power 0: Rules']);
  });
  test('a deleted chat takes its modes with it', async () => {
    chats.delete('c2');
    emit('CHAT_DELETED', { id: 'c2' });
    expect(await macroHandler({ chatId: 'c2' })).toBe('');
  });
});

describe('undo', () => {
  test('Disable All then Undo restores the chat\'s modes in the chat', async () => {
    await send({ type: 'disable_all' });
    expect(chats.get('c1')!.mode_toggles).toBeUndefined();
    await send({ type: 'undo_last' });
    expect(chats.get('c1')!.mode_toggles).toEqual(['Power 0: Rules']);
  });
});

describe('without the chat_mutation permission', () => {
  test('toggles still save, and the user is told to grant it', async () => {
    const real = spindle.chats.compareAndSetMetadata;
    (spindle.chats as any).compareAndSetMetadata = async () => {
      throw new Error('Permission denied: chat_mutation — Chat mutation permission not granted');
    };
    try {
      await send({ type: 'toggle_mode', modeName: 'New Name' });
      expect(chats.get('c1')!.mode_toggles).toEqual(['Power 0: Rules', 'New Name']);
      expect(toasts.some((t) => t.includes('chat_mutation'))).toBe(true);
    } finally {
      (spindle.chats as any).compareAndSetMetadata = real;
    }
  });
});

describe('deleted presets', () => {
  test('a preset deleted in Lumiverse is dropped from the list by itself', async () => {
    await send({ type: 'set_preset_block', presetId: 'p1', blockId: 'b-main-v2', presetName: 'Any Preset' });
    expect(config().presetBlocks.p1).toBeDefined();
    presets.delete('p1');
    emit('PRESET_DELETED', { id: 'p1' });
    await settle();
    expect(config().presetBlocks.p1).toBeUndefined();
    expect(lastState().presetBlocks.find((a: any) => a.presetId === 'p1')).toBeUndefined();
  });
  test('the drawer gets a fresh preset list without the deleted preset', async () => {
    await sleep(400);
    const list = [...sent].reverse().find((p) => p.type === 'presets_list');
    expect(list.refresh).toBe(true);
    expect(list.presets.map((p: any) => p.id)).not.toContain('p1');
  });
  test('Remove also works for a preset that no longer exists', async () => {
    presets.set('p9', { id: 'p9', name: 'Temp', revision: 1, blocks: [
      { id: 'm', name: 'Main', content: 'x', enabled: true, marker: null },
    ] });
    await send({ type: 'set_preset_block', presetId: 'p9', blockId: 'm', presetName: 'Temp' });
    presets.delete('p9'); // deleted without the signal reaching Mode Toggles
    await send({ type: 'clear_preset_block', presetId: 'p9' });
    expect(config().presetBlocks.p9).toBeUndefined();
    expect(lastState().presetBlocks.find((a: any) => a.presetId === 'p9')).toBeUndefined();
  });
});

describe('switching chats', () => {
  const onModes = () => lastState().modes.filter((m: any) => m.status === 'ON').map((m: any) => m.name);

  test('opening another chat sends that chat\'s modes right away', async () => {
    chats.set('c4', { mode_toggles: ['Power 0: Rules'] });
    chats.set('c5', {});
    activeChat = 'c4';
    emit('CHAT_SWITCHED', { chatId: 'c4' });
    await settle();
    expect(lastState().chatId).toBe('c4');
    expect(onModes()).toEqual(['Power 0: Rules']);
    expect(lastState().activeCount).toBe(1);

    activeChat = 'c5';
    emit('CHAT_SWITCHED', { chatId: 'c5' });
    await settle();
    expect(lastState().chatId).toBe('c5');
    expect(lastState().activeCount).toBe(0);
  });

  test('an older Lumiverse that only sends SETTINGS_UPDATED is handled too', async () => {
    activeChat = 'c4';
    emit('SETTINGS_UPDATED', { key: 'activeChatId', value: 'c4' });
    await settle();
    expect(lastState().chatId).toBe('c4');
    expect(lastState().activeCount).toBe(1);
  });

  test('the same switch arriving twice sends only one update', async () => {
    activeChat = 'c5';
    emit('CHAT_SWITCHED', { chatId: 'c5' });
    emit('SETTINGS_UPDATED', { key: 'activeChatId', value: 'c5' });
    await settle();
    const before = sent.length;
    emit('CHAT_SWITCHED', { chatId: 'c5' });
    await settle();
    expect(sent.length).toBe(before);
    expect(lastState().chatId).toBe('c5');
  });

  test('going back to the home screen keeps the last chat\'s state', async () => {
    const before = sent.length;
    activeChat = null;
    emit('CHAT_SWITCHED', { chatId: null });
    emit('SETTINGS_UPDATED', { key: 'theme', value: 'dark' });
    await settle();
    expect(sent.length).toBe(before);
    activeChat = 'c1';
  });
});
