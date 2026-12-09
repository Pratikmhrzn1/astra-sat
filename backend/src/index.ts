import { apiRoutes } from './api.router';
import { bootServer } from './core/http/server';
import { importRoutes } from './modules/import';
import { startChargeReporter } from './modules/billing';

// Composition root: the only file that wires core infrastructure to the modules.
bootServer({
  apiRoutes,
  importRoutes,
  // Tells astra-meta what was used, every 15 seconds, so the institution's wallet is charged
  startupJobs: async () => void startChargeReporter(),
}).catch((err) => {
  console.error('[boot] Failed to start server:', err);
  process.exit(1);
});
