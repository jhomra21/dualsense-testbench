import { render } from '@solidjs/web';
import { App } from './app/App';
import './style.css';

const root = document.getElementById('root');

if (!root) throw new Error('Application root was not found.');

render(() => <App />, root);
