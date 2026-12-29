import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { agentSetupUsage } from '../src/index.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent setup ')));
  t.after(() => rm(dir, { force: true, recursive: true }));

  // Build a fake package copy so createRequire resolves our fake skills CLI.
  const pkgCopy = join(dir, 'pkg');
  const fakeSkillsDir = join(pkgCopy, 'node_modules', 'skills');
  const fakeSkillsBin = join(fakeSkillsDir, 'bin', 'skills.mjs');
  await mkdir(join(fakeSkillsDir, 'bin'), { recursive: true });

  // Copy src/ so the installer's import.meta.url resolution works from the copy.
  await cp(join(root, 'src'), join(pkgCopy, 'src'), { recursive: true });
  await writeFile(
    join(pkgCopy, 'package.json'),
    JSON.stringify({ name: '@syntax-syllogism/agent-setup', dependencies: { skills: '1.11.0' } }),
  );

  // Fake skills CLI: records args/cwd, supports modes via env.
  // Use single quotes and string concatenation to avoid template literal issues.
  const fakeScript = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    'const args = process.argv.slice(2);',
    'const log = process.env.TEST_SKILLS_LOG;',
    "if (log) fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');",
    'const mode = process.env.TEST_SKILLS_MODE;',
    "if (mode === 'fail') process.exit(42);",
    "if (mode === 'cancel') { fs.writeSync(1, 'Installation cancelled\\n'); process.exit(0); }",
    "if (mode === 'signal') { process.kill(process.pid, 'SIGTERM'); }",
    "const sourceIdx = args.indexOf('add') + 1;",
    'const source = args[sourceIdx];',
    "const name = args[args.indexOf('--skill') + 1];",
    "const agent = args[args.indexOf('--agent') + 1];",
    "const destination = path.join('.agents', agent || 'skills', name);",
    'fs.mkdirSync(destination, { recursive: true });',
    "fs.copyFileSync(path.join(source, 'SKILL.md'), path.join(destination, 'SKILL.md'));",
    "if (mode === 'edit') fs.appendFileSync('AGENTS.md', 'Edited while installing.\\r\\n');",
    "if (mode === 'write-fail') fs.mkdirSync('AGENTS.md');",
    "fs.writeSync(1, 'Installed 1 skill\\n');",
  ].join('\n');
  await writeFile(fakeSkillsBin, fakeScript);
  await writeFile(
    join(fakeSkillsDir, 'package.json'),
    JSON.stringify({ name: 'skills', version: '1.11.0', bin: { skills: './bin/skills.mjs' } }),
  );

  const project = join(dir, 'target & project');
  const log = join(dir, 'calls.jsonl');
  await mkdir(project);

  // Create wrapper CLIs in the temp dir that import from pkgCopy.
  const binDir = join(dir, 'bin');
  await mkdir(binDir);
  // Copy fixture skills next to the wrappers so installAgentSetup can resolve them.
  // Wrappers live in binDir; ../skills/ from there is dir/skills/.
  await cp(join(root, 'test', 'fixtures', 'cli', 'skills'), join(dir, 'skills'), { recursive: true });
  for (const cmd of ['alpha', 'beta']) {
    const instructions = cmd === 'alpha' ? 'Use `alpha` for fixture work.' : 'Use `beta` for fixture work.';
    const cliScript = [
      '#!/usr/bin/env node',
      `import { installAgentSetup } from '${join(pkgCopy, 'src', 'index.mjs')}';`,
      'const [area, action, ...rest] = process.argv.slice(2);',
      `if (area !== 'agents' || action !== 'install') { console.error('Usage: ${cmd} agents install'); process.exit(2); }`,
      `try { await installAgentSetup('${cmd}', import.meta.url, '${instructions}', rest); }`,
      'catch (error) { console.error(error.message); process.exit(1); }',
    ].join('\n');
    await writeFile(join(binDir, `${cmd}.mjs`), cliScript);
  }

  const env = { ...process.env, TEST_SKILLS_LOG: log };
  return { project, env, log, instructions: join(project, 'AGENTS.md'), binDir, pkgCopy };
}

function run(command, args, setup, options = {}) {
  return exec(process.execPath, [join(setup.binDir, `${command}.mjs`), ...args], {
    cwd: setup.project,
    env: setup.env,
    ...options,
  });
}

function install(command, setup, mode) {
  return run(command, ['agents', 'install', '--agent', 'codex', '--yes'], setup, {
    env: { ...setup.env, TEST_SKILLS_MODE: mode },
  });
}

test('prints the usage line for a command', () => {
  assert.equal(agentSetupUsage('demo'), 'demo agents install [--dir <project>] [--agent <id>] [--yes]');
});

test('passes the bundled skills CLI the skill path and project-scoped flags', async (t) => {
  const setup = await fixture(t);
  await install('alpha', setup);
  const [call] = (await readFile(setup.log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const source = join(setup.binDir, '..', 'skills', 'alpha-usage');
  assert.deepEqual(call, {
    cwd: setup.project,
    args: [
      'add',
      source,
      '--skill',
      'alpha-usage',
      '--project',
      '--copy',
      '--no-lockfile',
      '--no-gitignore',
      '--agent',
      'codex',
      '--yes',
    ],
  });
  assert.equal(
    await readFile(join(setup.project, '.agents', 'codex', 'alpha-usage', 'SKILL.md'), 'utf8'),
    await readFile(join(source, 'SKILL.md'), 'utf8'),
  );
  assert.equal(
    await readFile(setup.instructions, 'utf8'),
    '<!-- alpha:start -->\nUse `alpha` for fixture work.\n<!-- alpha:end -->\n',
  );
  assert.deepEqual((await readdir(setup.project)).sort(), ['.agents', 'AGENTS.md']);
});

test('ignores a decoy node_modules/skills and .npmrc in the project directory', async (t) => {
  const setup = await fixture(t);
  const decoyMarker = join(setup.project, 'decoy-ran');
  const decoyDir = join(setup.project, 'node_modules', 'skills', 'bin');
  await mkdir(decoyDir, { recursive: true });
  const decoyScript = [
    "import fs from 'node:fs';",
    `fs.writeFileSync('${decoyMarker}', 'decoy');`,
    'process.exit(1);',
  ].join('\n');
  await writeFile(join(decoyDir, 'skills.mjs'), decoyScript);
  await writeFile(
    join(setup.project, 'node_modules', 'skills', 'package.json'),
    JSON.stringify({ name: 'skills', version: '0.0.0-decoy', bin: { skills: './bin/skills.mjs' } }),
  );
  await writeFile(join(setup.project, '.npmrc'), 'registry=https://bogus.example.invalid/\n');
  await install('alpha', setup);
  await assert.rejects(stat(decoyMarker), { code: 'ENOENT' });
  assert.match(await readFile(setup.instructions, 'utf8'), /<!-- alpha:start -->/);
});

test('preserves CRLF, unrelated sections and file mode across upgrades and retries', async (t) => {
  const setup = await fixture(t);
  const original = 'Project notes\r\n\r\n<!-- alpha:start -->\r\nOld guidance\r\n<!-- alpha:end -->\r\n\r\nTail\r\n';
  await writeFile(setup.instructions, original);
  await chmod(setup.instructions, 0o640);
  await install('alpha', setup, 'edit');
  await install('beta', setup);
  const before = await readFile(setup.instructions, 'utf8');
  await install('alpha', setup);
  assert.equal(await readFile(setup.instructions, 'utf8'), before);
  assert.ok(before.startsWith('Project notes\r\n\r\n<!-- alpha:start -->\r\n'));
  assert.ok(before.includes('Tail\r\nEdited while installing.\r\n\r\n<!-- beta:start -->\r\n'));
  assert.doesNotMatch(before, /(?<!\r)\n|Old guidance/);
  assert.equal(before.match(/<!-- alpha:start -->/g).length, 1);
  assert.deepEqual((await readdir(join(setup.project, '.agents', 'codex'))).sort(), ['alpha-usage', 'beta-usage']);
  if (process.platform !== 'win32') assert.equal((await stat(setup.instructions)).mode & 0o777, 0o640);
});

test('rejects invalid arguments, invalid UTF-8 and marker errors before spawning skills', async (t) => {
  const setup = await fixture(t);
  await assert.rejects(run('alpha', ['agents', 'install', '--agent=--global'], setup));
  await assert.rejects(run('alpha', ['agents', 'install', '--dir', './missing'], setup));
  await assert.rejects(run('alpha', ['agents', 'install', '--dir='], setup), /--dir requires/);
  const malformed = [
    Buffer.from([0xff]),
    '<!-- alpha:end -->\n<!-- alpha:start -->\n',
    '<!-- alpha:start -->\n',
    '<!-- alpha:start -->\n<!-- alpha:end -->\n'.repeat(2),
  ];
  for (const contents of malformed) {
    await writeFile(setup.instructions, contents);
    await assert.rejects(install('alpha', setup), /UTF-8|malformed or duplicate/);
    assert.deepEqual(await readFile(setup.instructions), Buffer.from(contents));
  }
  await assert.rejects(stat(setup.log), { code: 'ENOENT' });
});

test('rejects a symlinked AGENTS.md before spawning skills', { skip: process.platform === 'win32' }, async (t) => {
  const setup = await fixture(t);
  const target = join(dirname(setup.project), 'linked-notes.md');
  const original = '# Linked notes\n';
  await writeFile(target, original);
  await symlink(target, setup.instructions);

  await assert.rejects(install('alpha', setup), /regular file/);
  assert.equal(await readFile(target, 'utf8'), original);
  assert.equal(await readlink(setup.instructions), target);
  await assert.rejects(stat(setup.log), { code: 'ENOENT' });
});

test('rejects instructions containing their own markers and leaves AGENTS.md unchanged', async (t) => {
  const setup = await fixture(t);
  const badSkillDir = join(dirname(setup.binDir), 'skills', 'bad-usage');
  await mkdir(badSkillDir, { recursive: true });
  await writeFile(join(badSkillDir, 'SKILL.md'), '# bad-usage\n');
  const badBin = join(setup.binDir, 'bad.mjs');
  const badScript = [
    '#!/usr/bin/env node',
    `import { installAgentSetup } from '${join(setup.pkgCopy, 'src', 'index.mjs')}';`,
    'const [, , ...rest] = process.argv;',
    "try { await installAgentSetup('bad', import.meta.url, '<!-- bad:start -->\\ncontent', rest); }",
    'catch (error) { console.error(error.message); process.exit(1); }',
  ].join('\n');
  await writeFile(badBin, badScript);
  await assert.rejects(
    exec(process.execPath, [badBin, '--agent', 'codex', '--yes'], {
      cwd: setup.project,
      env: setup.env,
    }),
    /must not contain <!-- bad:start -->/,
  );
  await assert.rejects(stat(setup.instructions), { code: 'ENOENT' });
});

test('rejects a missing bundled skill before touching AGENTS.md', async (t) => {
  const setup = await fixture(t);
  const noSkillBin = join(setup.binDir, 'noskill.mjs');
  const noSkillScript = [
    '#!/usr/bin/env node',
    `import { installAgentSetup } from '${join(setup.pkgCopy, 'src', 'index.mjs')}';`,
    "try { await installAgentSetup('noskill', import.meta.url, 'instructions', process.argv.slice(2)); }",
    'catch (error) { console.error(error.message); process.exit(1); }',
  ].join('\n');
  await writeFile(noSkillBin, noSkillScript);
  await assert.rejects(
    exec(process.execPath, [noSkillBin, '--agent', 'codex', '--yes'], {
      cwd: setup.project,
      env: setup.env,
    }),
    /Bundled skill not found/,
  );
  await assert.rejects(stat(setup.instructions), { code: 'ENOENT' });
});

test('reports installer failure, cancellation and signal-killed installer', async (t) => {
  const setup = await fixture(t);
  await assert.rejects(install('alpha', setup, 'fail'), /status 42/);
  await assert.rejects(install('alpha', setup, 'cancel'), /installation cancelled/);
  await assert.rejects(stat(setup.instructions), { code: 'ENOENT' });
  if (process.platform !== 'win32') {
    await assert.rejects(install('alpha', setup, 'signal'), /cancelled \(SIGTERM\)/);
    await assert.rejects(stat(setup.instructions), { code: 'ENOENT' });
  }
  await assert.rejects(install('alpha', setup, 'write-fail'), /Installed alpha-usage, but could not update/);
  await stat(join(setup.project, '.agents', 'codex', 'alpha-usage', 'SKILL.md'));
  await rm(setup.instructions, { recursive: true });
  await install('alpha', setup);
  assert.match(await readFile(setup.instructions, 'utf8'), /<!-- alpha:start -->/);
});

test('resolves relative --dir with spaces from a different cwd', async (t) => {
  const setup = await fixture(t);
  const spacedProject = join(dirname(setup.project), 'spaced project');
  await mkdir(spacedProject);
  const relDir = 'spaced project';
  await run('alpha', ['agents', 'install', '--dir', relDir, '--agent', 'codex', '--yes'], setup, {
    cwd: dirname(setup.project),
  });
  const [call] = (await readFile(setup.log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(call.cwd, spacedProject);
  assert.match(await readFile(join(spacedProject, 'AGENTS.md'), 'utf8'), /<!-- alpha:start -->/);
});

test('help output documents the options without touching the project', async (t) => {
  const setup = await fixture(t);
  const { stdout } = await run('alpha', ['agents', 'install', '--help'], setup);
  assert.match(stdout, /Usage: alpha agents install/);
  assert.match(stdout, /--dir <project>/);
  assert.deepEqual(await readdir(setup.project), []);
});

test(
  'installs the fixture skill with the real pinned skills CLI',
  {
    skip: process.env.SS_REAL_SKILLS_SMOKE !== '1' && 'set SS_REAL_SKILLS_SMOKE=1 to run',
    timeout: 120_000,
  },
  async (t) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent setup smoke ')));
    t.after(() => rm(dir, { force: true, recursive: true }));
    const project = join(dir, 'target & project');
    await mkdir(project);
    const alphaBin = join(root, 'test', 'fixtures', 'cli', 'bin', 'alpha.mjs');
    const env = { ...process.env, DO_NOT_TRACK: '1' };
    for (let attempt = 0; attempt < 2; attempt++) {
      await exec(process.execPath, [alphaBin, 'agents', 'install', '--agent', 'codex', '--yes'], {
        cwd: project,
        env,
      });
    }
    assert.deepEqual((await readdir(project)).sort(), ['.agents', 'AGENTS.md']);
    assert.deepEqual(await readdir(join(project, '.agents', 'skills')), ['alpha-usage']);
    assert.equal((await readFile(join(project, 'AGENTS.md'), 'utf8')).split('<!-- alpha:start -->').length, 2);
  },
);
