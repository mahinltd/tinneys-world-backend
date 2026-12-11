import http from 'node:http';
import { createApp } from './src/app';
import { env } from './src/config/env';
import { runSystemBootstrap } from './src/infrastructure/database/bootstrap';
import { connectMongoDB, disconnectMongoDB } from './src/infrastructure/database/mongo';
import { initFirebaseAdmin } from './src/infrastructure/push/firebasePush';
import { startBackgroundWorkers, stopBackgroundWorkers } from './src/infrastructure/queue/worker';
import { connectRedis, disconnectRedis } from './src/infrastructure/redis/client';

async function startServer() {
  await connectRedis();
  await connectMongoDB();
  await runSystemBootstrap();
  initFirebaseAdmin();
  startBackgroundWorkers();

  const app = createApp();
  const server = http.createServer(app);

  server.listen(env.port, 'localhost', () => {
    console.log(`[Tinney's World Backend] Running on http://localhost:${env.port} (${env.nodeEnv})`);
  });

  const gracefulShutdown = async (signal: string) => {
    console.log(`[Tinney's World Backend] Received ${signal}. Shutting down gracefully...`);
    stopBackgroundWorkers();
    server.close(async () => {
      await disconnectMongoDB();
      await disconnectRedis();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[Startup Fatal]', err);
  process.exit(1);
});
