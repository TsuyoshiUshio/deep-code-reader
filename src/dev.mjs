import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { startServer } from './server/server.mjs';

const { values, positionals } = parseArgs({ options: { port: { type: 'string' } }, allowPositionals: true });
const port = Number(values.port ?? 0);
if (positionals.length > 1 || !Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('Usage: npm run dev -- <root> [--port N]');
}
const server = await startServer({
  root: resolve(positionals[0] ?? '.'),
  port,
  send: ({ prompt, displayPrompt }) => console.log(`${displayPrompt}\n${prompt}`),
});
console.log(`${server.url} (pid ${process.pid})`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
