import { Router } from 'express';
import { insightsStudentRoutes } from './modules/analytics';
import { sittingsStudentRoutes } from './modules/attempts';
import { accountRoutes } from './modules/auth';
import { misstepsStudentRoutes } from './modules/mistakes';
import { drillsStudentRoutes } from './modules/practice';
import { competencyRoutes } from './modules/taxonomy';

/**
 * Everything under `/api`. Mount paths are part of the contract the frontend depends on, so they stay under
 * /student even though the code is organised by domain: several domain routers share the prefix, and each applies
 * its own gate. (The question loader, /api/import, is mounted separately: see core/http/app.ts.)
 */
export const apiRoutes = Router();

apiRoutes.use('/auth', accountRoutes);

apiRoutes.use('/student', sittingsStudentRoutes);
apiRoutes.use('/student', drillsStudentRoutes);
apiRoutes.use('/student', misstepsStudentRoutes);
apiRoutes.use('/student', insightsStudentRoutes);

// Reference data for any signed-in student.
apiRoutes.use('/skills', competencyRoutes);
