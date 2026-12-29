import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';

// Created by running or browsing a skill, so never an edit worth protecting.
const GENERATED = new Set(['__pycache__', '.DS_Store']);

/** Hashes the names and contents of a skill folder (or a single loose file). */
export async function fingerprint(root: string): Promise<string> {
  const lines: string[] = [];
  const visit = async (absolute: string, relative: string): Promise<void> => {
    const info = await lstat(absolute);
    if (info.isDirectory()) {
      for (const name of (await readdir(absolute)).sort()) {
        if (!GENERATED.has(name)) await visit(path.join(absolute, name), `${relative}/${name}`);
      }
      return;
    }
    const content = info.isSymbolicLink() ? `link:${await readlink(absolute)}` : await readFile(absolute);
    lines.push(`${relative}\0${createHash('sha256').update(content).digest('hex')}`);
  };
  await visit(root, '');
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** Fingerprints every top-level entry of an active skills folder. */
export async function fingerprintChildren(directory: string): Promise<Map<string, string>> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  const result = new Map<string, string>();
  for (const name of names.sort()) {
    if (!GENERATED.has(name)) result.set(name, await fingerprint(path.join(directory, name)));
  }
  return result;
}
