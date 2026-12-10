import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import { getAnotool, listAnotools, pressAnotoolButton } from './anotools.handlers.js';

/**
 * anoTools feature router: the small apps that a member has in their
 * anoPod. Three routes at level "setup", all for the caller's own tools:
 * the list, one tool whole, and one press of a button of a tool's page.
 * A business pod is refused by all three.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anotoolsRouter = Router();

anotoolsRouter.post('/list-anotools', requireSetup, listAnotools);
anotoolsRouter.post('/get-anotool', requireSetup, getAnotool);
anotoolsRouter.post('/press-anotool-button', requireSetup, pressAnotoolButton);
