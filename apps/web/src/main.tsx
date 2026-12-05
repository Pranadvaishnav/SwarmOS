import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './fonts.css';
import './styles.css';
import './theme.css';

createRoot(document.getElementById('root')!).render(<App />);

// Decorative loops pause whenever the tab is hidden.
const syncHidden = () => document.documentElement.classList.toggle('page-hidden', document.hidden);
document.addEventListener('visibilitychange', syncHidden);
syncHidden();
