/**
 * Add context, symbol search (C68): after the query is typed, the picker opens
 * at once in VS Code's busy state while the workspace symbol search runs, and
 * fills in when it lands.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakePick {
  busy: boolean;
  busyWhenShown?: boolean;
  items: Array<{ label: string; symbol?: unknown }>;
  selectedItems: Array<{ label: string; symbol?: unknown }>;
  placeholder: string;
  show(): void;
  hide(): void;
  dispose(): void;
  onDidAccept(handler: () => void): { dispose(): void };
  onDidHide(handler: () => void): { dispose(): void };
  disposed: boolean;
}

const world = vi.hoisted(() => ({
  picks: [] as unknown[],
  search: undefined as undefined | { resolve: (symbols: unknown[]) => void; reject: (error: Error) => void },
}));

vi.mock('vscode', () => {
  const uri = (path: string) => ({ path, toString: () => path });
  return {
    Uri: { file: uri },
    Selection: class { constructor(public start: unknown, public end: unknown) {} },
    workspace: {
      workspaceFolders: undefined,
      asRelativePath: (value: { path: string }) => value.path,
    },
    commands: {
      executeCommand: vi.fn(() => new Promise<unknown[]>((resolve, reject) => { world.search = { resolve, reject }; })),
    },
    window: {
      showQuickPick: vi.fn(() => Promise.resolve({ attachmentKind: 'symbol' })),
      showInputBox: vi.fn(() => Promise.resolve('Widget')),
      createQuickPick: vi.fn(() => {
        const accept: Array<() => void> = [];
        const hide: Array<() => void> = [];
        const pick: FakePick = {
          busy: false,
          items: [],
          selectedItems: [],
          placeholder: '',
          disposed: false,
          show() { pick.busyWhenShown = pick.busy; },
          hide() { for (const handler of hide) handler(); },
          dispose() { pick.disposed = true; },
          onDidAccept(handler) { accept.push(handler); return { dispose() {} }; },
          onDidHide(handler) { hide.push(handler); return { dispose() {} }; },
        };
        (pick as unknown as { fireAccept: () => void }).fireAccept = () => { for (const handler of accept) handler(); };
        world.picks.push(pick);
        return pick;
      }),
    },
  };
});

vi.mock('../app/attachments', () => ({
  inclusiveAttachmentRange: () => ({ startLine: 1, endLine: 1 }),
  resolveAttachment: vi.fn(async (kind: string) => ({ kind })),
}));

const lastPick = (): FakePick & { fireAccept(): void } => world.picks.at(-1) as FakePick & { fireAccept(): void };
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function symbol(name: string) {
  return {
    name,
    location: {
      uri: { path: `/work/${name}.ts`, toString: () => `/work/${name}.ts` },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
    },
  };
}

beforeEach(() => {
  world.picks = [];
  world.search = undefined;
});

describe('symbol search shows a busy picker while it runs', () => {
  it('opens the picker busy before the search lands, fills it in after, and returns the picked symbol', async () => {
    const { pickContextAttachment } = await import('./contextAttachmentPicker.js');

    const attached = pickContextAttachment();
    await tick();

    const pick = lastPick();
    expect(pick.busyWhenShown).toBe(true);
    expect(pick.busy).toBe(true);
    expect(pick.items).toEqual([]);

    world.search!.resolve([symbol('Widget')]);
    await tick();
    expect(pick.busy).toBe(false);
    expect(pick.items.map((item) => item.label)).toEqual(['Widget']);

    pick.selectedItems = [pick.items[0]!];
    pick.fireAccept();
    await expect(attached).resolves.toEqual({ kind: 'symbol' });
    expect(pick.disposed).toBe(true);
  });

  it('a search that fails ends the busy state, closes the picker and still reaches the caller', async () => {
    const { pickContextAttachment } = await import('./contextAttachmentPicker.js');

    const attached = pickContextAttachment();
    await tick();
    const pick = lastPick();
    expect(pick.busy).toBe(true);

    world.search!.reject(new Error('The symbol provider crashed'));
    await expect(attached).rejects.toThrow('The symbol provider crashed');
    expect(pick.busy).toBe(false);
    expect(pick.disposed).toBe(true);
  });

  it('closing the picker while it is still searching attaches nothing', async () => {
    const { pickContextAttachment } = await import('./contextAttachmentPicker.js');

    const attached = pickContextAttachment();
    await tick();
    const pick = lastPick();

    pick.hide();
    await expect(attached).resolves.toBeUndefined();
    expect(pick.disposed).toBe(true);

    world.search!.resolve([symbol('Widget')]);
    await tick();
  });
});
