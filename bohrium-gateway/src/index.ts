import { definePlugin, hostCall, log } from '@jieapi/plugin-sdk';
import { app } from './core/app';
import { setLogForwarder } from './core/log';
import { handlers } from './handlers';

setLogForwarder((entry) => {
  void hostCall('host.log', {
    level: entry.level,
    message: entry.message.slice(0, 2000),
    tag: 'bohrium-gateway'
  }).catch(() => undefined);
});

process.on('unhandledRejection', (reason) => {
  log(`bohrium-gateway unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
});

void app.ensureInit().catch((error) => {
  log(`bohrium-gateway init failed: ${error instanceof Error ? error.message : String(error)}`);
});

definePlugin({ handlers });
