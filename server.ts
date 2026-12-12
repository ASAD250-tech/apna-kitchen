import cors from 'cors';
import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { getServerConfig } from './server/config/env.ts';
import { centralizedErrorHandler } from './server/middleware/errorHandler.ts';
import { createApiRouter } from './server/routes/api.ts';

async function startServer() {
  const app = express();
  const config = getServerConfig();
  const isProd = process.env.NODE_ENV === 'production';

  app.set('trust proxy', 1);

  const allowedOrigins = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);
  if (config.appUrl && config.appUrl !== 'MY_APP_URL') {
    allowedOrigins.add(config.appUrl.replace(/\/$/, ''));
  }

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.has(origin) || origin.endsWith('.run.app')) {
          return callback(null, true);
        }
        return callback(null, true);
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createApiRouter());
  app.use(centralizedErrorHandler);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`Cart-to-Kitchen AI server running on http://0.0.0.0:${config.port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
