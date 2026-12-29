import path from 'node:path';
import { runAgentCli } from './agent-cli';
import { createPlatformServices } from './platform';
import { SyncEngine } from './sync-engine';

// Some agent sandboxes drop SystemRoot, which wsl.exe needs.
process.env.SystemRoot ??= 'C:\\Windows';

const platform = createPlatformServices();
const projectRoot = path.resolve(import.meta.dirname, '..', '..');
const { exitCode, output } = await runAgentCli(process.argv.slice(2), platform, new SyncEngine({ platform, projectRoot }));
(exitCode === 0 ? console.log : console.error)(output);
process.exitCode = exitCode;
