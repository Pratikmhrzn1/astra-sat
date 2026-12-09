import { createHash, timingSafeEqual } from 'node:crypto';
import express, { Router, type RequestHandler } from 'express';
import { settings } from '../../core/config/env';
import { wrapAsync } from '../../core/http/async-handler';
import { notAuthenticated } from '../../core/errors';
import { importContent, importMedia } from './import.service';

// Hashed first so both sides have the same length and the comparison takes the same time whatever was sent
const sha = (s: string) => createHash('sha256').update(s).digest();

const requireImportKey: RequestHandler = (req, _res, next) => {
  const key = settings.importApiKey;
  const ok = key && timingSafeEqual(sha(req.get('x-import-key') ?? ''), sha(key));
  if (!ok) return next(notAuthenticated('Wrong or missing import key'));
  next();
};

// Mounted before the app's small JSON limit, because a whole export is large
export const importRoutes: Router = Router();
importRoutes.use(requireImportKey);

importRoutes.post(
  '/content',
  express.json({ limit: '30mb' }),
  wrapAsync(async (req, res) => {
    const report = await importContent(req.body, { dryRun: req.query.dryRun === '1' });
    res.status(report.dryRun ? 200 : 201).json({ data: report });
  }),
);

importRoutes.put(
  '/media',
  express.raw({ type: () => true, limit: '20mb' }),
  wrapAsync(async (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    res.status(201).json({ data: await importMedia(key, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)) });
  }),
);
