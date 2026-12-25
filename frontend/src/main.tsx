import React from 'react';
import ReactDOM from 'react-dom/client';
import Root from '@/app/App';
import { bindSessionToTransport, useSessionVault } from '@/features/auth';
import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/literata';
import 'katex/dist/katex.min.css';
import '@/app/styles/index.css';
import { loadBranding } from '@/shared/lib/branding';

loadBranding();

// Before the first render, so no request can go out without the session.
bindSessionToTransport();

// A new link from Astra replaces whoever used this browser before: forget them before anything renders
if (window.location.pathname === '/launch' && window.location.hash.includes('token=')) {
  useSessionVault.getState().logout();
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
