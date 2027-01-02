import './index.css';
import { countVisits } from './analytics';

// Every page is plain HTML by the time it's published, so visitors don't download React. Only the dev server draws it here.
if (import.meta.env.DEV) void import('./dev');
countVisits();
