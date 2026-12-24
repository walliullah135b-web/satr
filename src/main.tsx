import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/schibsted-grotesk';
import './style.css';
import './motion';
import { App } from './App';

// Only the owner ever needs this part, so visitors never download it. The server checks every request it makes.
const Admin = lazy(() => import('./site/Admin').then((m) => ({ default: m.Admin })));

createRoot(document.getElementById('root')!).render(/^\/admin\/?$/.test(location.pathname) ? <Suspense><Admin /></Suspense> : <App />);
