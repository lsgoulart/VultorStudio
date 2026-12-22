import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
// A ponte carrega junto com o app, antes de qualquer tela pedir dados.
import './bridge';
import { router } from './router';
import './styles/main.css';

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.mount('#app');
