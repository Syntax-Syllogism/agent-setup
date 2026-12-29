# Agent Setup

Project-scoped agent guidance installer for Syntax & Syllogism CLIs.

A CLI that depends on this package gains an `agents install` command. It writes
a short usage section to the project's `AGENTS.md` and copies the CLI's bundled
usage skill into the project with the pinned
[Vercel Skills](https://github.com/vercel-labs/skills) CLI.

## Install

```bash
npm install @syntax-syllogism/agent-setup
```

Requires Node.js 22 or later.

## Usage

Wire the installer into a CLI. The skill is read from
`skills/<command>-usage/` next to the CLI's `bin/` directory, so ship that
folder in the package.

```js
#!/usr/bin/env node
import { agentSetupUsage, installAgentSetup } from '@syntax-syllogism/agent-setup';

const [area, action, ...rest] = process.argv.slice(2);
if (area === 'agents' && action === 'install') {
  try {
    await installAgentSetup('my-cli', import.meta.url, 'Use `my-cli check` before committing.', rest);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
} else {
  console.error(`Usage: ${agentSetupUsage('my-cli')}`);
  process.exit(2);
}
```

Users then run:

```sh
my-cli agents install
my-cli agents install --dir "../operator guide" --agent codex --yes
```

| Option            | Meaning                                                 |
| ----------------- | ------------------------------------------------------- |
| `--dir <project>` | Existing project directory (default: current directory) |
| `--agent <id>`    | Vercel Skills agent ID, for deterministic selection     |
| `--yes`           | Skip installer prompts, for unattended setup            |

The Skills CLI is a dependency of this package. The installer runs it from this
package's own `node_modules` and does not run `npx` itself. The installed skill
stays in the project after the CLI is uninstalled. Rerun setup after a CLI
upgrade to refresh both the `AGENTS.md` section and the skill.

### API

- `agentSetupUsage(command)` returns the one-line usage string.
- `installAgentSetup(command, binUrl, instructions, args)` parses `args`,
  installs `skills/<command>-usage` relative to `binUrl`, then replaces the
  `<!-- <command>:start -->` … `<!-- <command>:end -->` block in `AGENTS.md`
  with `instructions`, or appends the block if none exists. It throws an `Error`
  with a user-facing message on failure.

### Behavior

- Line endings, file mode and unrelated sections of `AGENTS.md` are preserved.
  `instructions` may use LF or CRLF; they are written with the file's line ending.
- `AGENTS.md` is checked before the installer runs. Invalid UTF-8, a symlink or
  malformed managed comments stop setup with `AGENTS.md` unchanged.
- `instructions` that contain the command's own start or end marker are rejected
  before anything is written, so a later install cannot find duplicate markers.
- The bundled `skills/<command>-usage/SKILL.md` is checked before the installer
  runs. If it is missing, the error names the expected path; add `skills` to the
  package's `files` field.
- An installer failure or cancellation leaves `AGENTS.md` unchanged but can
  leave partial skill copies. A write failure after installation leaves the
  skill installed. Repeat the command after fixing the reported problem.
- Installs are project-scoped copies. Setup opts out of skills lockfiles and
  `.gitignore` edits.

## Development

```bash
npm install
npm test
npm run check
```

`npm run check` runs Prettier and markdownlint-cli2.

The installer pins Vercel Skills 1.11.0 as an exact `skills` dependency in
`package.json`. To update the pin, change that version and run `npm install` to
update `package-lock.json`, then update the tests and this page, and run the
smoke test against the real CLI. Check interactive cancellation by hand too:
the pinned CLI can exit with status zero when a user cancels.

```sh
SS_REAL_SKILLS_SMOKE=1 npm test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Security

See [SECURITY.md](SECURITY.md) for how to report vulnerabilities.

## License

[MIT](LICENSE) © Jacob Richter
