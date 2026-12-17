const express = require('express');
const cors = require('cors');
const path = require('node:path');

function createApp({
    loginHandler,
    applicationsRouter,
    analyticsRouter,
    monitoringRouter,
    controlsRouter,
    publicDir,
    requireAuth,
    allowedOrigins
}) {
    const app = express();
    const authMiddleware = requireAuth || ((req, res, next) => next());
    app.use(cors({ origin: allowedOrigins?.length ? allowedOrigins : false }));
    app.use(express.json());
    app.use(express.static(publicDir));

    app.post('/api/auth/login', loginHandler);
    app.use(applicationsRouter);
    app.use('/api', authMiddleware);
    app.use(analyticsRouter);
    app.use(monitoringRouter);
    app.use(controlsRouter);

    app.use((req, res) => {
        res.sendFile(path.join(publicDir, 'index.html'));
    });

    return app;
}

module.exports = { createApp };
