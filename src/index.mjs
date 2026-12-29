import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { stripVTControlCharacters, parseArgs } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareInstructions } from './instructions.mjs';

const require = createRequire(import.meta.url);

function resolveSkillsBin() {
  const pkgPath = require.resolve('skills/package.json');
  const pkg = require(pkgPath);
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.skills;
  if (!bin) throw new Error('skills package does not declare a bin entry.');
  return resolve(dirname(pkgPath), bin);
}

async function installSkill(args, cwd) {
  const binPath = resolveSkillsBin();
  await new Promise((resolve, reject) => {
    // skills 1.11.0 exits zero when an interactive install is cancelled.
    // Forward its prompts and require its successful installation summary.
    const child = spawn(process.execPath, [binPath, ...args], { cwd, stdio: ['inherit', 'pipe', 'inherit'] });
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
    child.once('error', reject);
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
  --agent <id>     Agent selected through the skills CLI
  --yes            Skip installer prompts`);
    return;
  }
  if (values.dir === '') throw new Error('--dir requires a project directory.');
  if (values.agent !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(values.agent)) {
    throw new Error('--agent requires one skills agent ID (for example codex).');
  }
  const cwd = resolve(values.dir ?? process.cwd());
  if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw new Error(`Project directory does not exist: ${cwd}`);
  const name = `${command}-usage`;
  const source = fileURLToPath(new URL(`../skills/${name}`, binUrl));
  const skillMd = join(source, 'SKILL.md');
  if (!(await stat(skillMd).catch(() => null))?.isFile()) {
    throw new Error(`Bundled skill not found: ${skillMd}. List the skills directory in the package's "files" field.`);
  }
  const path = join(cwd, 'AGENTS.md');
  const writeInstructions = await prepareInstructions(path, command, instructions);
  const skillsArgs = ['add', source, '--skill', name, '--project', '--copy', '--no-lockfile', '--no-gitignore'];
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
