import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

async function snapshot(path) {
  const stat = await lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return { contents: Buffer.alloc(0), stat };
  if (!stat.isFile()) throw new Error(`${path} must be a regular file (symlinks are unsupported).`);
  return { contents: await readFile(path), stat };
}

function sameSnapshot(before, after) {
  if (!before.stat || !after.stat) return before.stat === after.stat;
  return (
    before.stat.ino === after.stat.ino &&
    before.stat.dev === after.stat.dev &&
    before.stat.mode === after.stat.mode &&
    before.stat.ctimeNs === after.stat.ctimeNs &&
    before.contents.equals(after.contents)
  );
}

function merge(contents, command, instructions) {
  let original;
  try {
    original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents);
  } catch {
    throw new Error('AGENTS.md must contain valid UTF-8.');
  }

  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = original.slice(bom.length);
  const eol = body.match(/\r?\n/)?.[0] ?? '\n';
  const start = `<!-- ${command}:start -->`;
  const end = `<!-- ${command}:end -->`;
  const normalizedInstructions = instructions.replace(/\r\n?/g, '\n');
  const markers = [...body.matchAll(/[^\n]+/g)].filter(([line]) => line.includes(start) || line.includes(end));
  const block = [start, normalizedInstructions, end].join('\n').replaceAll('\n', eol);

  if (markers.length === 0) {
    const separator = !body || body.endsWith(eol + eol) ? '' : body.endsWith(eol) ? eol : eol + eol;
    return bom + body + separator + block + eol;
  }
  if (markers.length !== 2 || markers[0][0].trimEnd() !== start || markers[1][0].trimEnd() !== end) {
    throw new Error(`AGENTS.md has malformed or duplicate ${command} markers.`);
  }
  const [opening, closing] = markers;
  const endIndex = closing.index + closing[0].trimEnd().length;
  return bom + body.slice(0, opening.index) + block + body.slice(endIndex);
}

export async function prepareInstructions(path, command, instructions) {
  const startMarker = `<!-- ${command}:start -->`;
  const endMarker = `<!-- ${command}:end -->`;
  if (instructions.includes(startMarker) || instructions.includes(endMarker)) {
    throw new Error(`instructions for "${command}" must not contain ${startMarker} or ${endMarker}.`);
  }
  let current = await snapshot(path);
  let updated = merge(current.contents, command, instructions);
  return async function writeInstructions() {
    // Rebase on edits during the installer and recheck immediately before the atomic rename.
    for (let attempt = 0; attempt < 3; attempt++) {
      const latest = await snapshot(path);
      if (!sameSnapshot(current, latest)) {
        current = latest;
        updated = merge(current.contents, command, instructions);
      }
      if (current.contents.equals(Buffer.from(updated))) return;
      const temporaryPath = join(dirname(path), `.AGENTS.md.${randomUUID()}.tmp`);
      const file = await open(temporaryPath, 'wx', 0o666);
      try {
        try {
          await file.writeFile(updated);
          if (current.stat) await file.chmod(Number(current.stat.mode & 0o7777n));
        } finally {
          await file.close();
        }
        if (!sameSnapshot(current, await snapshot(path))) continue;
        await rename(temporaryPath, path);
        return;
      } finally {
        await rm(temporaryPath, { force: true });
      }
    }
    throw new Error('AGENTS.md changed repeatedly during setup. Retry when editing is complete.');
  };
}
