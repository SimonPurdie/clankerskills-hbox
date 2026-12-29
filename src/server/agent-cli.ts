import path from 'node:path';
import { parseArgs } from 'node:util';
import { compareNames, resolveSelection, sameResolvedSkills, sameStringSet } from '../shared/selection';
import type { CatalogEntry } from '../shared/types';
import { discoverCatalog } from './catalog';
import { loadSelectorConfig } from './config';
import { fingerprint, fingerprintChildren } from './fingerprint';
import { withSyncLock } from './lock';
import type { PlatformServices } from './platform';
import type { SyncEngine } from './sync-engine';

export const HELP = `Clankerskills: copy active skills from the skill repo to Windows and WSL.

  status                 Show what a sync would change. Changes nothing.
  sync                   Apply repo changes, keeping the current active selection.
    --activate NAME      Also make a standalone skill or pack active (repeatable).
    --deactivate NAME    Stop a skill or pack being active (repeatable).
    --discard-edits      Erase changes that exist only in an active folder.

A sync is refused, with nothing changed, if it would erase such edits.
Exit code: 0 on success, 1 if refused or failed.`;

function entryNamed(entries: CatalogEntry[], name: string): CatalogEntry {
  const match = entries.find((entry) => entry.id === name || entry.name === name);
  if (match) return match;
  const pack = entries.find((entry) => entry.kind === 'pack' && entry.skills.some((skill) => skill.name === name));
  if (pack) throw new Error(`"${name}" belongs to the pack "${pack.name}". Packs are activated as a whole: use "${pack.name}".`);
  throw new Error(`No skill or pack named "${name}" is in the repo. A skill needs a SKILL.md directly inside its folder.`);
}

export async function runAgentCli(
  args: string[],
  platform: PlatformServices,
  engine: Pick<SyncEngine, 'recover' | 'sync'>,
): Promise<{ exitCode: number; output: string }> {
  const lines: string[] = [];
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        activate: { type: 'string', multiple: true, default: [] },
        deactivate: { type: 'string', multiple: true, default: [] },
        'discard-edits': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    const command = positionals[0];
    if (values.help || !command) return { exitCode: 0, output: HELP };
    if (positionals.length > 1 || !['status', 'sync'].includes(command)) {
      throw new Error(`Unknown command: ${positionals.join(' ')}\n\n${HELP}`);
    }
    const syncing = command === 'sync';
    if (!syncing && (values.activate.length || values.deactivate.length || values['discard-edits'])) {
      throw new Error('status takes no options.');
    }

    await withSyncLock(platform.repositoryPath, async () => {
      if (syncing) lines.push(...await engine.recover());
      const { config, warning } = await loadSelectorConfig(platform.repositoryPath);
      if (!config) {
        throw new Error(`${warning ?? 'No active selection has been saved yet.'} Ask the user to choose skills and Sync in the Clankerskills app.`);
      }

      const entries = await discoverCatalog(platform.repositoryPath);
      const known = new Set(entries.map((entry) => entry.id));
      const selected = new Set(config.selectedEntries);
      for (const name of values.deactivate) {
        const missing = config.selectedEntries.find((id) => !known.has(id) && (id === name || id.slice(id.indexOf(':') + 1) === name));
        selected.delete(missing ?? entryNamed(entries, name).id);
      }
      for (const name of values.activate) selected.add(entryNamed(entries, name).id);

      const { resolvedSkills, conflicts, unknownIds } = resolveSelection(entries, selected);
      const problems = [
        ...unknownIds.map((id) => {
          const name = id.slice(id.indexOf(':') + 1);
          return `Active entry "${name}" is no longer a ${id.split(':')[0]} in the repo. If that is intended, sync with --deactivate "${name}".`;
        }),
        ...conflicts.map((conflict) =>
          `More than one active skill is named "${conflict.destinationName}": ${conflict.sources.map((source) => source.sourceRelativePath).join(', ')}.`),
      ];

      const wsl = await platform.detectWsl();
      const repoPrints = new Map<string, string>();
      for (const entry of entries) {
        for (const skill of entry.kind === 'pack' ? entry.skills : [entry]) {
          repoPrints.set(skill.relativePath, await fingerprint(path.join(platform.repositoryPath, skill.relativePath)));
        }
      }
      const wanted = new Map(resolvedSkills.map((skill) => [skill.destinationName, repoPrints.get(skill.sourceRelativePath)!]));
      const edits: string[] = [];
      let changed = false;
      for (const [label, directory] of [['Windows', platform.windowsTargetPath], ['WSL', wsl.windowsPath]]) {
        const active = await fingerprintChildren(directory);
        const describe = (word: string, names: string[]) => {
          if (names.length === 0) return;
          changed = true;
          lines.push(`${label} ${word}: ${names.sort(compareNames).join(', ')}`);
        };
        describe('add', [...wanted.keys()].filter((name) => !active.has(name)));
        describe('update', [...wanted.keys()].filter((name) => active.has(name) && active.get(name) !== wanted.get(name)));
        describe('remove', [...active.keys()].filter((name) => !wanted.has(name)));

        for (const [name, print] of active) {
          const inRepo = [...repoPrints].some(([relative, value]) => path.basename(relative) === name && value === print);
          if (!inRepo && config.fingerprints?.[name] !== print) edits.push(path.join(directory, name));
        }
      }
      const inactive = entries.filter((entry) => !selected.has(entry.id)).map((entry) => entry.name);
      if (inactive.length > 0) lines.push(`In the repo but not active: ${inactive.join(', ')}`);

      const editReport = edits.length === 0 ? [] : [
        'These active copies match neither the repo nor the last recorded sync, so they may hold edits that exist nowhere else:',
        ...edits.map((edit) => `  ${edit}`),
        'Compare each with its repo source and copy anything worth keeping into the repo. Then sync with --discard-edits.',
      ];
      if (!syncing) {
        lines.push(...problems, ...editReport);
        if (!changed && problems.length === 0) lines.push('Up to date.');
        return;
      }
      if (problems.length > 0) throw new Error(problems.join('\n'));
      if (edits.length > 0 && !values['discard-edits']) throw new Error(editReport.join('\n'));

      const settled = !changed && config.fingerprints &&
        sameStringSet(selected, config.selectedEntries) &&
        sameResolvedSkills(resolvedSkills, config.resolvedSkills) &&
        config.wslDistro === wsl.distro && config.wslHome === wsl.home;
      if (settled) {
        lines.push('Already up to date.');
        return;
      }
      const result = await engine.sync(entries, [...selected]);
      lines.push(...result.warnings, `Synced ${result.config.resolvedSkills.length} skills to Windows and WSL (${wsl.distro}).`);
    });
    return { exitCode: 0, output: lines.join('\n') };
  } catch (error) {
    const heading = args[0] === 'sync' ? 'Sync did not complete.\n' : '';
    return { exitCode: 1, output: [...lines, `${heading}${(error as Error).message}`].join('\n') };
  }
}
