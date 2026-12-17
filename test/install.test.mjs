import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { agentSetupUsage } from '../src/index.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const fixtureBin = (command) => fileURLToPath(new URL(`./fixtures/cli/bin/${command}.mjs`, import.meta.url));

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent setup ')));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const project = join(dir, 'target & project');
  const bin = join(dir, 'bin');
  const shim = join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js');
  const log = join(dir, 'calls.jsonl');
  await Promise.all([mkdir(project), mkdir(dirname(shim), { recursive: true })]);
  await writeFile(
    shim,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const args = process.argv.slice(2);
    fs.appendFileSync(process.env.TEST_NPX_LOG, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
    const mode = process.env.TEST_NPX_MODE;
    if (mode === 'fail') process.exit(42);
    if (mode === 'cancel') {
      fs.writeSync(1, 'Installation cancelled\\n');
      process.exit(0);
    }
    const name = args[args.indexOf('--skill') + 1];
    const agent = args[args.indexOf('--agent') + 1];
    const destination = path.join('.agents', agent, name);
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(path.join(args[3], 'SKILL.md'), path.join(destination, 'SKILL.md'));
    if (mode === 'edit') fs.appendFileSync('AGENTS.md', 'Edited while installing.\\r\\n');
    if (mode === 'write-fail') fs.mkdirSync('AGENTS.md');
    fs.writeSync(1, 'Installed 1 skill\\n');
  `,
  );
  if (process.platform !== 'win32') {
    await writeFile(
      join(bin, 'npx'),
      '#!/bin/sh\nexec "$TEST_NODE" "$(dirname "$0")/node_modules/npm/bin/npx-cli.js" "$@"\n',
      { mode: 0o755 },
    );
  }
  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH,
    TEST_NODE: process.execPath,
    TEST_NPX_LOG: log,
  };
  return { project, env, log, instructions: join(project, 'AGENTS.md') };
}

function run(command, args, setup, options = {}) {
  return exec(process.execPath, [fixtureBin(command), ...args], { cwd: setup.project, env: setup.env, ...options });
}

function install(command, setup, mode) {
  return run(command, ['agents', 'install', '--agent', 'codex', '--yes'], setup, {
    env: { ...setup.env, TEST_NPX_MODE: mode },
  });
}

test('prints the usage line for a command', () => {
  assert.equal(agentSetupUsage('demo'), 'demo agents install [--dir <project>] [--agent <id>] [--yes]');
});

test('passes the pinned skills CLI the bundled skill and project-scoped flags', async (t) => {
  const setup = await fixture(t);
  await install('alpha', setup);
  const [call] = (await readFile(setup.log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const source = fileURLToPath(new URL('./fixtures/cli/skills/alpha-usage', import.meta.url));
  assert.deepEqual(call, {
    cwd: setup.project,
    args: [
      '--yes',
      'skills@1.11.0',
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

test('rejects invalid arguments, invalid UTF-8 and marker errors before calling npx', async (t) => {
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
  if (process.platform !== 'win32') {
    await rm(setup.instructions);
    await symlink(join(root, 'package.json'), setup.instructions);
    await assert.rejects(install('alpha', setup), /regular file/);
  }
  await assert.rejects(stat(setup.log), { code: 'ENOENT' });
});

test('reports installer failure, zero-exit cancellation and a completed skill after a write failure', async (t) => {
  const setup = await fixture(t);
  await assert.rejects(install('alpha', setup, 'fail'), /status 42/);
  await assert.rejects(install('alpha', setup, 'cancel'), /installation cancelled/);
  await assert.rejects(stat(setup.instructions), { code: 'ENOENT' });
  if (process.platform !== 'win32') {
    await assert.rejects(
      run('alpha', ['agents', 'install'], setup, {
        env: { ...setup.env, PATH: setup.project },
      }),
      /Install Node.js with npm/,
    );
  }
  await assert.rejects(install('alpha', setup, 'write-fail'), /Installed alpha-usage, but could not update/);
  await stat(join(setup.project, '.agents', 'codex', 'alpha-usage', 'SKILL.md'));
  await rm(setup.instructions, { recursive: true });
  await install('alpha', setup);
  assert.match(await readFile(setup.instructions, 'utf8'), /<!-- alpha:start -->/);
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
    const setup = await fixture(t);
    const env = { ...process.env, DO_NOT_TRACK: '1' };
    for (let attempt = 0; attempt < 2; attempt++) {
      await run('alpha', ['agents', 'install', '--agent', 'codex', '--yes'], setup, { env });
    }
    assert.deepEqual((await readdir(setup.project)).sort(), ['.agents', 'AGENTS.md']);
    assert.deepEqual(await readdir(join(setup.project, '.agents', 'skills')), ['alpha-usage']);
    assert.equal((await readFile(setup.instructions, 'utf8')).split('<!-- alpha:start -->').length, 2);
  },
);
