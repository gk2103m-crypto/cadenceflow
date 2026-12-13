import './server/loadEnv.ts';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { orchestrator } from './server/engine/orchestrator.ts';
import { apiRouter } from './server/routes/api.ts';

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env.PORT || 3000);

  app.use(express.json({ limit: '2mb' }));
  app.use('/api', apiRouter);

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`CadenceFlow server running on http://0.0.0.0:${port}`);
  });

  const gracefulExit = async () => {
    server.close();
    await orchestrator.shutdown();
    process.exit(0);
  };
  process.once('SIGINT', () => void gracefulExit());
  process.once('SIGTERM', () => void gracefulExit());
}

void startServer();
