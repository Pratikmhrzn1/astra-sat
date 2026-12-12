import express, { type Express, type Router } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { sql } from 'drizzle-orm';
import { settings } from '../config/env';
import { database } from '../db';
import { errorResponder, unmatchedRouteHandler } from './middleware/error';

/**
 * Builds the Express application.
 *
 * Kept free of side effects (no port binding, no migrations) so tests can
 * construct an app without starting a server — see http/server.ts for boot.
 * The API router is passed in so core never imports a feature module.
 */
export function buildApp(apiRoutes: Router, importRoutes?: Router): Express {
  const app = express();

  // Behind nginx/Render: trust one proxy hop so req.ip and `secure` reflect the
  // original request rather than the proxy's connection.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(
    cors({
      origin: settings.http.corsOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    }),
  );
  // The import endpoint (modules/import) reads its own, much larger body, so it is mounted first.
  if (importRoutes) app.use('/api/import', importRoutes);
  app.use(express.json({ limit: settings.http.jsonBodyLimit }));
  app.use(express.urlencoded({ extended: true, limit: settings.http.jsonBodyLimit }));
  app.use(cookieParser());

  // Alive only if the database answers. Uptime Kuma and meta's dots read this.
  app.get('/health', async (_req, res) => {
    try {
      await database.execute(sql`select 1`);
      res.json({ status: 'ok', timestamp: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'degraded' });
    }
  });

  app.use('/api', apiRoutes);
  app.use('/uploads', express.static(settings.uploads.dir));

  // Order matters: unmatched route first, then the single error responder.
  app.use(unmatchedRouteHandler);
  app.use(errorResponder);

  return app;
}
