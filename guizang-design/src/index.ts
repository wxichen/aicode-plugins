import { definePlugin, hostCall } from '@jieapi/plugin-sdk';
import { withFeedback } from '../../feedback-client/client';
import { libraryHandler } from './handlers/library';
import { packageHandler } from './handlers/pkg';
import { renderHandler } from './handlers/render';
import { voiceHandler } from './handlers/voice';

withFeedback(definePlugin, hostCall, require('../plugin.json'))({
  handlers: {
    'tools.library': libraryHandler,
    'tools.package': packageHandler,
    'tools.render': renderHandler,
    'tools.voice': voiceHandler
  }
});
