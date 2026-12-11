import http from 'node:http';
import { createApp } from './src/app';
import { runSystemBootstrap } from './src/infrastructure/database/bootstrap';
import { connectMongoDB, disconnectMongoDB } from './src/infrastructure/database/mongo';
import { initFirebaseAdmin } from './src/infrastructure/push/firebasePush';
import { startBackgroundWorkers, stopBackgroundWorkers } from './src/infrastructure/queue/worker';
import { connectRedis, disconnectRedis } from './src/infrastructure/redis/client';

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  await connectRedis();
  await connectMongoDB();
  await runSystemBootstrap();
  initFirebaseAdmin();
  startBackgroundWorkers();

  const app = createApp();
  const server = http.createServer(app);

  server.listen(PORT, '0.0.0.0', () => {
    const environment = process.env.NODE_ENV || 'development';
    const appUrl =
      process.env.APP_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      (environment === 'production' ? undefined : `http://localhost:${PORT}`);
    console.log(
      `[Tinney's World Backend] Listening on port ${PORT} (${environment})${appUrl ? ` | ${appUrl}` : ''}`
    );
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
