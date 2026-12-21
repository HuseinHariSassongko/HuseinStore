import { app } from './src/app.js';
import { config } from './src/config.js';

const server = app.listen(config.port, config.host, () => {
  console.log(`${config.storeName} berjalan di http://${config.host}:${config.port}`);
});

server.on('error', (err) => {
  console.error('Server gagal berjalan:', err.message);
  process.exit(1);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
