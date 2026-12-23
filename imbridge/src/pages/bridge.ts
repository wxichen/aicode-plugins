import { createApp } from 'vue';
import { AicodeUI } from '@jieapi/plugin-sdk/ui';
import '@jieapi/plugin-sdk/ui.css';
import App from './bridge.vue';

createApp(App).use(AicodeUI).mount('#app');
