import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { stripVTControlCharacters, parseArgs } from 'node:util';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareInstructions } from './instructions.mjs';

const skillsVersion = '1.11.0';
const missingNpx = 'npx is required. Install Node.js with npm and make it available on PATH.';

async function npxInvocation() {
  if (process.platform !== 'win32') return ['npx'];
  // npm ships npx.cmd next to this JS entry point. Invoke it with Node so cmd.exe
  // never interprets arguments containing spaces or shell metacharacters.
  const path = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  for (const dir of path.split(delimiter).filter(Boolean)) {
    const cli = join(dir.replace(/^"|"$/g, ''), 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if ((await stat(cli).catch(() => null))?.isFile()) return [process.execPath, cli];
  }
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if ((await stat(bundled).catch(() => null))?.isFile()) return [process.execPath, bundled];
  throw new Error(missingNpx);
}

async function installSkill(args, cwd) {
  const [command, ...prefix] = await npxInvocation();
  await new Promise((resolve, reject) => {
    // skills 1.11.0 exits zero when an interactive install is cancelled.
    // Forward its prompts and require its successful installation summary.
    const child = spawn(command, [...prefix, ...args], { cwd, stdio: ['inherit', 'pipe', 'inherit'] });
    let tail = '';
    let installed = false;
    let cancelled = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
      const output = stripVTControlCharacters(tail + chunk);
      installed ||= /\bInstalled 1 skill\b/.test(output);
      cancelled ||= output.includes('Installation cancelled');
      tail = (tail + chunk).slice(-128);
    });
    child.once('error', (error) => reject(error.code === 'ENOENT' ? new Error(missingNpx) : error));
    child.once('close', (code, signal) => {
      if (cancelled || signal) reject(new Error(`skills installation cancelled${signal ? ` (${signal})` : ''}.`));
      else if (code !== 0) reject(new Error(`skills exited with status ${code}.`));
      else if (!installed) reject(new Error('skills did not report a successful install.'));
      else resolve();
    });
  });
}

export function agentSetupUsage(command) {
  return `${command} agents install [--dir <project>] [--agent <id>] [--yes]`;
}

export async function installAgentSetup(command, binUrl, instructions, args) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string' },
      agent: { type: 'string' },
      yes: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(`Usage: ${agentSetupUsage(command)}

Update AGENTS.md and copy the bundled usage skill into the project.
  --dir <project>  Existing project directory (default: current directory)
  --agent <id>     Agent selected through npx skills
  --yes            Skip installer prompts`);
    return;
  }
  if (values.dir === '') throw new Error('--dir requires a project directory.');
  if (values.agent !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(values.agent)) {
    throw new Error('--agent requires one skills agent ID (for example codex).');
  }
  const cwd = resolve(values.dir ?? process.cwd());
  if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw new Error(`Project directory does not exist: ${cwd}`);
  const path = join(cwd, 'AGENTS.md');
  const writeInstructions = await prepareInstructions(path, command, instructions);
  const name = `${command}-usage`;
  const source = fileURLToPath(new URL(`../skills/${name}`, binUrl));
  const skillsArgs = [
    '--yes',
    `skills@${skillsVersion}`,
    'add',
    source,
    '--skill',
    name,
    '--project',
    '--copy',
    '--no-lockfile',
    '--no-gitignore',
  ];
  if (values.agent) skillsArgs.push('--agent', values.agent);
  if (values.yes) skillsArgs.push('--yes');
  try {
    await installSkill(skillsArgs, cwd);
  } catch (error) {
    throw new Error(`AGENTS.md was left unchanged. ${error.message} Check the installer output and retry setup.`);
  }
  try {
    await writeInstructions();
  } catch (error) {
    throw new Error(
      `Installed ${name}, but could not update ${path}: ${error.message} Retry setup after fixing the file.`,
    );
  }
  console.log(`Installed ${name} and updated ${path}.`);
}
