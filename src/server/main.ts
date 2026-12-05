import 'dotenv/config';
import { createApp } from './app';
import { loadConfig } from './config';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = createApp(config);
  const port = await app.start();
  const s = app.feed.getSession();
  const { clock } = app.feed;
  console.log(`TASE Trader server listening on http://localhost:${port}  (WebSocket: ws://localhost:${port}/ws)`);
  console.log(
    `  broker=${app.broker.name} | feed=${app.feed.connection} | clock=${clock.mode}${clock.mode === 'REPLAY' ? ` x${clock.speed}` : ''} | ` +
      `IST ${s.localDate} ${s.localTime} | phase=${s.phase}`,
  );

  const shutdown = async () => {
    console.log('Shutting down…');
    await app.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(`Fatal: ${(err as Error).message}`);
  process.exit(1);
});
