#!/usr/bin/env node
import { installAgentSetup } from '../../../../src/index.mjs';

const [area, action, ...rest] = process.argv.slice(2);
if (area !== 'agents' || action !== 'install') {
  console.error('Usage: alpha agents install');
  process.exit(2);
}
try {
  await installAgentSetup('alpha', import.meta.url, 'Use `alpha` for fixture work.', rest);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
