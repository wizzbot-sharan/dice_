const express = require('express');
const { INTERNAL_ERROR } = require('../internalError');

function createControlsRouter({ actions }) {
    const router = express.Router();

    const handle = (actionName, getInput = () => undefined) => async (req, res) => {
        try {
            const result = await actions[actionName](getInput(req));
            return res.status(result.status).json(result.body);
        } catch (err) {
            return res.status(500).json({ error: INTERNAL_ERROR });
        }
    };

    if (actions.purgeClient) router.post('/api/purge-client', handle('purgeClient', req => req.body));
    if (actions.listBlacklistedClients) router.get('/api/blacklisted-clients', handle('listBlacklistedClients'));
    if (actions.blacklistClient) router.post('/api/blacklisted-clients', handle('blacklistClient', req => req.body));
    if (actions.restoreClient) router.delete('/api/blacklisted-clients/:applywizz_id', handle('restoreClient', req => req.params.applywizz_id));
    if (actions.saveClientCredentials) router.post('/api/client-credentials', handle('saveClientCredentials', req => req.body));
    if (actions.resetClientCredentials) router.delete('/api/client-credentials/:applywizz_id', handle('resetClientCredentials', req => req.params.applywizz_id));
    if (actions.runClient) router.post('/api/run-client', handle('runClient', req => req.body));

    if (actions.triggerRun) router.post('/api/trigger', handle('triggerRun', req => req.body));
    if (actions.purgeQueue) router.post('/api/purge-queue', handle('purgeQueue'));
    if (actions.syncClients) router.post('/api/sync-clients', handle('syncClients'));
    if (actions.archiveSummary) router.get('/api/archive-summary', handle('archiveSummary'));
    if (actions.archiveScrapedJobs) router.post('/api/archive-scraped-jobs', handle('archiveScrapedJobs'));

    return router;
}

module.exports = { createControlsRouter };
