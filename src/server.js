import { loadConfig } from './config.js';
import { createApp } from './app.js';

const config = loadConfig();
createApp(config).listen(config.port, () => {
  console.log(`carepay-web-plugin API listening on :${config.port}`);
});
