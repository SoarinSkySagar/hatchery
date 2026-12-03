import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadStack } from '../src/stack/load';
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';
import { pruneTeam } from '../src/tree/prune';
import { initRoot, spawnTeam } from '../src/tree/spawn';

// usage: tsx scripts/spawn-one.ts <stack.yaml> [--team <label>] [--prune]
const args = process.argv.slice(2);
const file = resolve(args[0] ?? '../templates/example.yaml');
const teamIdx = args.indexOf('--team');
let text = readFileSync(file, 'utf8');
if (teamIdx >= 0) text = text.replace(/^team:.*$/m, `team: ${args[teamIdx + 1]}`);
const stack = loadStack(text);

const ctx = await buildLiveCtx(readEnv(), new URL('../../data', import.meta.url).pathname);
const t0 = Date.now();
const tree = await initRoot(ctx, 300);
console.log('root ready', tree.root, 'topics', tree.nodes[tree.root]!.topics);
const lead = await spawnTeam(stack, ctx);
const nodes = Object.values(ctx.store.load()!.nodes).filter((n) => n.team === stack.team);
for (const n of nodes) console.log(n.role.padEnd(8), n.name, n.hederaAccountId, JSON.stringify(n.topics));
console.log(`spawned ${lead.name} in ${Math.round((Date.now() - t0) / 1000)}s`);
if (args.includes('--prune')) {
  await pruneTeam(stack.team, ctx);
  console.log('pruned', stack.team);
}
ctx.close();
