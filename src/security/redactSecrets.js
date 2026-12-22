const SECRET_NAME = /(?:DATABASE_URL|_PASSWORD|_SECRET|_TOKEN|_KEY|_KEY_ID)$/i;
const POSTGRES_URL = /\bpostgres(?:ql)?:\/\/[^\s"'<>;,)]*/gi;

function redactSecrets(value, env = process.env) {
    let message = String(value);
    const secrets = Object.entries(env)
        .filter(([name, secret]) => SECRET_NAME.test(name) && typeof secret === 'string' && secret.length >= 6)
        .map(([, secret]) => secret)
        .sort((a, b) => b.length - a.length);
    for (const secret of secrets) {
        message = message.replaceAll(secret, '[REDACTED]');
    }
    return message.replace(POSTGRES_URL, '[REDACTED]');
}

module.exports = { redactSecrets };
