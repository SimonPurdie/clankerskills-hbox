import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WindowsTargetDriver } from '../src/server/targets';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('WindowsTargetDriver', () => {
  it('flattens staged sources and can restore the previous target', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clankerskills-target-'));
    temporaryDirectories.push(root);
    const repository = path.join(root, 'repo');
    const target = path.join(root, '.agents', 'skills');
    await mkdir(path.join(repository, 'Pack', 'nested'), { recursive: true });
    await writeFile(path.join(repository, 'Pack', 'nested', 'SKILL.md'), '# packed');
    await mkdir(path.join(target, 'old'), { recursive: true });
    await writeFile(path.join(target, 'old', 'SKILL.md'), '# old');

    const driver = new WindowsTargetDriver(target, 'test-sync');
    await driver.prepare(repository, [{ entryId: 'pack:Pack', sourceRelativePath: path.join('Pack', 'nested'), destinationName: 'nested' }]);
    await driver.commit();
    expect(await readdir(target)).toEqual(['nested']);
    expect(await readFile(path.join(target, 'nested', 'SKILL.md'), 'utf8')).toBe('# packed');

    await driver.rollback();
    expect(await readdir(target)).toEqual(['old']);
    await driver.cleanup();
  });

  it('does not clear an untouched target when no backup exists', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'clankerskills-target-'));
    temporaryDirectories.push(root);
    const target = path.join(root, '.agents', 'skills');
    await mkdir(path.join(target, 'keep'), { recursive: true });
    const driver = new WindowsTargetDriver(target, 'not-started');
    await driver.rollback();
    expect(await readdir(target)).toEqual(['keep']);
  });
});


const failRename = vi.hoisted(() => vi.fn(() => false));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: async (from: string, to: string) => {
    if (path.basename(from) === 'writing-for-agents' && failRename()) {
      throw Object.assign(new Error('EPERM: operation not permitted, rename ' + from + ' -> ' + to), { code: 'EPERM' });
    }
    return fs.rename(from, to);
  }};
});

it('preserves unmoved skills after EPERM during backup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'clankerskills-target-'));
  temporaryDirectories.push(root);
  const target = path.join(root, 'skills');
  const names = ['first', 'writing-for-agents', 'zzz'];
  for (const name of names) await mkdir(path.join(target, name), { recursive: true });
  const driver = new WindowsTargetDriver(target, 'partial');
  await driver.prepare(root, []);
  failRename.mockReturnValue(true);
  try {
    await expect(driver.commit()).rejects.toThrow(/EPERM.*writing-for-agents.*backup/);
    await driver.rollback();
    expect((await readdir(target)).sort()).toEqual(names);
  } finally {
    failRename.mockReturnValue(false);
  }
});