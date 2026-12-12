import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { scrollEdges } from './scrollEdges'
import 'tabulator-tables/dist/css/tabulator.min.css'
import './style.css'

createApp(App).use(createPinia()).directive('scroll-edges', scrollEdges).mount('#app')
