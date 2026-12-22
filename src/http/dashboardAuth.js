const crypto = require('node:crypto');
const { INTERNAL_ERROR } = require('./internalError');

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function getAuthSecret(config = process.env) {
    const configured = config?.DASHBOARD_AUTH_SECRET;
    if (typeof configured === 'string' && configured.trim()) {
        return configured.trim();
    }
    return null;
}

function signAuthToken(subject, secret, ttlMs = TOKEN_TTL_MS) {
    const payload = {
        sub: String(subject),
        exp: Date.now() + ttlMs
    };
    const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigPart = crypto.createHmac('sha256', secret).update(payloadPart).digest('base64url');
    return `${payloadPart}.${sigPart}`;
}

function verifyAuthToken(token, secret) {
    if (typeof token !== 'string' || typeof secret !== 'string' || !secret) {
        return null;
    }
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return null;
    }
    const [payloadPart, sigPart] = parts;
    const expectedSig = crypto.createHmac('sha256', secret).update(payloadPart).digest('base64url');
    const providedBuf = Buffer.from(sigPart, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        return null;
    }
    try {
        const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
        if (!payload || typeof payload.sub !== 'string' || typeof payload.exp !== 'number') {
            return null;
        }
        if (payload.exp <= Date.now()) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}

function createLoginHandler(config = process.env) {
    return async (req, res) => {
        try {
            const { username, password } = req.body || {};
            const expectedUser = typeof config.DASHBOARD_USERNAME === 'string' ? config.DASHBOARD_USERNAME.trim() : '';
            const expectedPass = typeof config.DASHBOARD_PASSWORD === 'string' ? config.DASHBOARD_PASSWORD.trim() : '';
            const secret = getAuthSecret(config);
            if (!expectedUser || !expectedPass || !secret) {
                return res.status(503).json({ error: 'Dashboard auth is not configured' });
            }
            const inputUser = (username ? String(username) : '').trim();
            const inputPass = (password ? String(password) : '').trim();

            if (inputUser === expectedUser && inputPass === expectedPass) {
                const token = signAuthToken(inputUser, secret);
                return res.json({ success: true, token });
            }
            return res.status(401).json({ error: 'Invalid username or password' });
        } catch (e) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    };
}

function createAuthMiddleware(config = process.env) {
    return (req, res, next) => {
        const secret = getAuthSecret(config);
        if (!secret) {
            return res.status(503).json({ error: 'Dashboard auth secret is not configured' });
        }
        const authHeader = req.headers?.authorization || '';
        const match = /^Bearer\s+(.+)$/i.exec(String(authHeader).trim());
        if (!match) {
            return res.status(401).json({ error: 'Authentication required' });
        }
        const payload = verifyAuthToken(match[1].trim(), secret);
        if (!payload) {
            return res.status(401).json({ error: 'Invalid or expired token' });
        }
        req.auth = payload;
        return next();
    };
}

module.exports = { createLoginHandler, createAuthMiddleware, verifyAuthToken };
