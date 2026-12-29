import assert from 'node:assert/strict';
import { watch, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareInstructions } from '../src/instructions.mjs';

for (const [style, eol] of [
  ['LF', '\n'],
  ['CRLF', '\r\n'],
]) {
  test(`prepareInstructions normalizes CRLF instructions for an ${style} file`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-setup-inst-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'AGENTS.md');
    await writeFile(path, `# Initial${eol}`);

    const writeInstructions = await prepareInstructions(path, 'alpha', 'Use alpha.\r\nRead the docs.');
    await writeInstructions();

    assert.equal(
      await readFile(path, 'utf8'),
      ['# Initial', '', '<!-- alpha:start -->', 'Use alpha.', 'Read the docs.', '<!-- alpha:end -->', ''].join(eol),
    );
  });
}

test('prepareInstructions rebases a concurrent edit and writes both changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-setup-inst-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'AGENTS.md');
  await writeFile(path, '# Initial\n');

  const writeInstructions = await prepareInstructions(path, 'alpha', 'Use alpha.');
  await writeFile(path, '# Concurrent edit\n');
  await writeInstructions();

  assert.equal(
    await readFile(path, 'utf8'),
    '# Concurrent edit\n\n<!-- alpha:start -->\nUse alpha.\n<!-- alpha:end -->\n',
  );
});

test('prepareInstructions fails after three concurrent edits without clobbering AGENTS.md', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-setup-inst-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'AGENTS.md');
  await writeFile(path, '# Initial\n');

  const writeInstructions = await prepareInstructions(path, 'alpha', 'Use alpha.');
  let edits = 0;
  const seen = new Set();
  const watcher = watch(dir, (_event, filename) => {
    if (!filename || !filename.startsWith('.AGENTS.md.') || seen.has(filename)) return;
    seen.add(filename);
    edits++;
    writeFileSync(path, `# Concurrent edit ${edits}\n`);
  });
  t.after(() => watcher.close());

  await assert.rejects(writeInstructions(), /AGENTS\.md changed repeatedly during setup/);
  assert.equal(edits, 3);
  assert.equal(await readFile(path, 'utf8'), '# Concurrent edit 3\n');
});
