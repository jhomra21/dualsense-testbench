import { render } from '@solidjs/web';
import { App } from './app/App';
import './style.css';
import './panels.css';

const root = document.getElementById('root');

if (!root) throw new Error('Application root was not found.');

render(() => <App />, root);
