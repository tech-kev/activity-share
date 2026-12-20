import { config } from './config.js';
import { createApp } from './app.js';

const app = createApp();

app.listen(config.port, config.host, () => {
  // eslint-disable-next-line no-console
  console.log(`Activity Share läuft auf http://${config.host}:${config.port} (prod=${config.isProd})`);
});
