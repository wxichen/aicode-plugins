import { definePlugin } from '@jieapi/plugin-sdk';
import { libraryHandler } from './handlers/library';
import { packageHandler } from './handlers/pkg';
import { renderHandler } from './handlers/render';
import { voiceHandler } from './handlers/voice';

definePlugin({
  handlers: {
    'tools.library': libraryHandler,
    'tools.package': packageHandler,
    'tools.render': renderHandler,
    'tools.voice': voiceHandler
  }
});
