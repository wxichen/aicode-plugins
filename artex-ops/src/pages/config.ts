import { createApp, type Plugin } from 'vue';
import App from './config.vue';
import './ui.css';

const app = createApp(App);
const ui = (window as unknown as { AicodeUI?: Plugin }).AicodeUI;
if (ui) app.use(ui);
app.mount('#app');
