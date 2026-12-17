const express = require('express');
const cors = require('cors');
const path = require('node:path');

function createApp({ loginHandler, applicationsRouter, analyticsRouter, monitoringRouter, controlsRouter, publicDir }) {
    const app = express();
    app.use(cors());
    app.use(express.json());
    app.use(express.static(publicDir));

    app.post('/api/auth/login', loginHandler);
    app.use(applicationsRouter);
    app.use(analyticsRouter);
    app.use(monitoringRouter);
    app.use(controlsRouter);

    app.use((req, res) => {
        res.sendFile(path.join(publicDir, 'index.html'));
    });

    return app;
}

module.exports = { createApp };
