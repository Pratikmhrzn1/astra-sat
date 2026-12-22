import React from 'react';
import ReactDOM from 'react-dom/client';
import Root from '@/app/App';
import { bindSessionToTransport } from '@/features/auth';
import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/literata';
import 'katex/dist/katex.min.css';
import '@/app/styles/index.css';
import { loadBranding } from '@/shared/lib/branding';

loadBranding();

// Before the first render, so no request can go out without the session.
bindSessionToTransport();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
