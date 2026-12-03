// Production entry point loaded by ../index.html. Uses the published handoff
// (imd-deployment.json beside index.html), the allowlisted Base RPCs and the
// visitor's wallet. No demo data exists in the shipped page.
import { startApp } from './app.js';

export const app = startApp({ document });
