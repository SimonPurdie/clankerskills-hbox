import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAgentCli } from '../src/server/agent-cli';
import { loadSelectorConfig, writeSelectorConfig } from '../src/server/config';
import { withSyncLock } from '../src/server/lock';
import type { PlatformServices } from '../src/server/platform';
import { SyncEngine } from '../src/server/sync-engine';

let root: string;
let repo: string;
let windows: string;
let wsl: string;
let run: (...args: string[]) => Promise<{ exitCode: number; output: string }>;

async function skill(directory: string, name: string, text = name) {
  await mkdir(path.join(directory, name), { recursive: true });
  await writeFile(path.join(directory, name, 'SKILL.md'), text);
}
const read = (directory: string, name: string) => readFile(path.join(directory, name, 'SKILL.md'), 'utf8');

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'clankerskills-cli-'));
  repo = path.join(root, 'repo');
  windows = path.join(root, 'windows', 'skills');
  wsl = path.join(root, 'wsl', 'skills');
  await skill(repo, 'solo');
  await skill(repo, 'spare');
  await skill(path.join(repo, 'bundle'), 'packed');
  await writeSelectorConfig(repo, {
    version: 1, selectedEntries: ['skill:solo'], resolvedSkills: [], syncId: 'old', wslDistro: 'Test', wslHome: '/home/test',
  });

  let staged: string[] = [];
  const platform: PlatformServices = {
    windowsHome: root,
    repositoryPath: repo,
    windowsTargetPath: windows,
    detectWsl: async () => ({ distro: 'Test', home: '/home/test', linuxPath: '/home/test/.agents/skills', windowsPath: wsl }),
    listWslDirectories: async () => [],
    convertWindowsPath: async (_target, value) => value,
    // Stands in for wsl-sync.sh: sh helper operation target syncId [repository source name ...]
    runWsl: async (_target, args) => {
      if (args[2] === 'prepare') staged = args.slice(6);
      if (args[2] !== 'commit') return;
      await rm(wsl, { recursive: true, force: true });
      await mkdir(wsl, { recursive: true });
      for (let i = 0; i < staged.length; i += 2) {
        await cp(path.join(repo, staged[i]), path.join(wsl, staged[i + 1]), { recursive: true });
      }
    },
    openFolder: async () => {},
  };
  const engine = new SyncEngine({ platform, projectRoot: root });
  run = (...args) => runAgentCli(args, platform, engine);
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe('agent CLI', () => {
  it('applies repeated repo edits, then reports being up to date', async () => {
    expect(await run('sync')).toMatchObject({ exitCode: 0 });
    await skill(repo, 'solo', 'second');
    expect((await run('status')).output).toContain('Windows update: solo');
    expect(await read(windows, 'solo')).toBe('solo');
    expect(await run('sync')).toMatchObject({ exitCode: 0 });
    expect(await read(windows, 'solo')).toBe('second');
    expect(await read(wsl, 'solo')).toBe('second');
    expect((await run('sync')).output).toContain('Already up to date.');
  });

  it('activates and deactivates by name, and explains names it cannot use', async () => {
    expect((await run('sync', '--activate', 'packed')).output).toContain('use "bundle"');
    expect((await run('sync', '--activate', 'nope')).exitCode).toBe(1);
    await run('sync', '--activate', 'bundle', '--deactivate', 'solo');
    expect(await readdir(windows)).toEqual(['packed']);
    expect((await loadSelectorConfig(repo)).config?.selectedEntries).toEqual(['pack:bundle']);
  });

  it.each(['windows', 'wsl'])('refuses to erase edits made only in the %s folder', async (side) => {
    await run('sync');
    const target = side === 'windows' ? windows : wsl;
    await skill(target, 'solo', 'edited');
    await skill(target, 'stray');
    await skill(repo, 'solo', 'repo edit');
    const refused = await run('sync');
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain(path.join(target, 'solo'));
    expect(refused.output).toContain(path.join(target, 'stray'));
    expect(await read(target, 'solo')).toBe('edited');
    expect(await run('sync', '--discard-edits')).toMatchObject({ exitCode: 0 });
    expect(await read(target, 'solo')).toBe('repo edit');
    expect(await readdir(target)).toEqual(['solo']);
  });

  it('requires confirmation that a missing active skill was removed on purpose', async () => {
    await run('sync');
    await rm(path.join(repo, 'solo'), { recursive: true });
    const refused = await run('sync');
    expect(refused).toMatchObject({ exitCode: 1 });
    expect(refused.output).toContain('--deactivate "solo"');
    expect(await run('sync', '--deactivate', 'solo')).toMatchObject({ exitCode: 0 });
    expect(await readdir(windows)).toEqual([]);
  });

  it('refuses to guess a selection when none is saved', async () => {
    await rm(path.join(repo, '.skill-selector.json'));
    await skill(windows, 'solo');
    expect((await run('sync')).exitCode).toBe(1);
    expect(await readdir(windows)).toEqual(['solo']);
  });
});

it('runs one sync at a time and gives up after the timeout', async () => {
  const events: string[] = [];
  await withSyncLock(root, async () => {
    await expect(withSyncLock(root, async () => events.push('early'), 50)).rejects.toThrow(/still running/);
    events.push('first');
  });
  await withSyncLock(root, async () => events.push('second'));
  expect(events).toEqual(['first', 'second']);
});
