function createLoginHandler(config = process.env) {
    return async (req, res) => {
        try {
            const { username, password } = req.body || {};
            const expectedUser = (config.DASHBOARD_USERNAME || 'admin').trim();
            const expectedPass = (config.DASHBOARD_PASSWORD || 'applywizz2026').trim();
            const inputUser = (username ? String(username) : '').trim();
            const inputPass = (password ? String(password) : '').trim();

            if (inputUser === expectedUser && inputPass === expectedPass) {
                return res.json({ success: true, token: 'applywizz-session-token' });
            }
            return res.status(401).json({ error: 'Invalid username or password' });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    };
}

module.exports = { createLoginHandler };
