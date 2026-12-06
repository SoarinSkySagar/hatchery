import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource/big-shoulders-display/700';
import '@fontsource/big-shoulders-display/800';
import '@fontsource/hanken-grotesk/400';
import '@fontsource/hanken-grotesk/500';
import '@fontsource/hanken-grotesk/600';
import '@fontsource/hanken-grotesk/700';
import '@fontsource/jetbrains-mono/400';
import '@fontsource/jetbrains-mono/500';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/landing.css';
import './styles/pages.css';
import './styles/app.css';
import './styles/guide.css';
import App from './App';
import { SessionProvider } from './data/session';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
