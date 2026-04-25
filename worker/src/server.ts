import { Hono } from 'hono';
import { serve } from '@hono/node-server';

const app = new Hono();

app.get('/health', (c) => {
  return c.json({ status: 'ok' });
});

export { app };

const isDirectRun = process.argv[1]?.endsWith('server.ts') ||
  process.argv[1]?.endsWith('server.js');

if (isDirectRun) {
  const port = parseInt(process.env.PORT ?? '8080', 10);
  serve({ fetch: app.fetch, port }, () => {
    console.log(`Worker listening on port ${port}`);
  });
}
