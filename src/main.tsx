import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/geist-mono';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startStratum } from './store/bridge';

startStratum();

const root = document.getElementById('root');
if (!root) throw new Error('STRATUM: #root element missing from index.html');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
