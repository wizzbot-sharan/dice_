const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets } = require('../src/security/redactSecrets');

test('redactSecrets masks configured secret values and PostgreSQL URLs', () => {
    const env = {
        DATABASE_URL: 'postgres://db_user:db_password@db.example.test/app',
        AWS_SECRET_ACCESS_KEY: 'aws-secret-example',
        DICE_PASSWORD: 'dice-password-example'
    };
    const message = `DB ${env.DATABASE_URL}; AWS ${env.AWS_SECRET_ACCESS_KEY}; Dice ${env.DICE_PASSWORD}`;
    assert.equal(redactSecrets(message, env), 'DB [REDACTED]; AWS [REDACTED]; Dice [REDACTED]');
    assert.equal(redactSecrets('Failed postgres://other:password@host.example/test', {}), 'Failed [REDACTED]');
});

test('redactSecrets leaves ordinary messages intact', () => {
    assert.equal(redactSecrets('Queue started', {}), 'Queue started');
});
