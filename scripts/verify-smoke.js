#!/usr/bin/env node
/**
 * Automated Playwright UI + HTTP API smoke suite covering the 5 mapped
 * features in .agents/skills/verify/features/ against verify-server.js.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const { chromium } = require('playwright');

const PORT = process.env.VERIFY_PORT || '3199';
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SERVER_PATH = path.resolve(__dirname, '../.agents/skills/verify/scripts/verify-server.js');
const SMOKE_USERNAME = process.env.DASHBOARD_USERNAME || `smoke_${crypto.randomBytes(4).toString('hex')}`;
const SMOKE_PASSWORD = process.env.DASHBOARD_PASSWORD || crypto.randomBytes(12).toString('hex');
const SMOKE_AUTH_SECRET = process.env.DASHBOARD_AUTH_SECRET || crypto.randomBytes(32).toString('hex');

function startVerificationServer() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [SERVER_PATH], {
            env: {
                PATH: process.env.PATH,
                VERIFY_PORT: PORT,
                DASHBOARD_USERNAME: SMOKE_USERNAME,
                DASHBOARD_PASSWORD: SMOKE_PASSWORD,
                DASHBOARD_AUTH_SECRET: SMOKE_AUTH_SECRET
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let stderr = '';
        const timeout = setTimeout(() => {
            child.kill('SIGTERM');
            reject(new Error(`Timed out waiting for verify-server.js on port ${PORT}. stderr=${stderr}`));
        }, 10000);

        child.stdout.on('data', (chunk) => {
            const text = chunk.toString();
            if (text.includes('[VERIFY] Dice verification server listening')) {
                clearTimeout(timeout);
                resolve(child);
            }
        });

        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });

        child.on('exit', (code) => {
            clearTimeout(timeout);
            reject(new Error(`verify-server.js exited early with code ${code}. stderr=${stderr}`));
        });
    });
}

async function runSmoke() {
    let serverProc = null;
    let browser = null;

    try {
        serverProc = await startVerificationServer();
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();

        // 1. Login: invalid + valid
        await page.goto(BASE_URL, { waitUntil: 'networkidle' });
        await page.waitForSelector('text=Dice Login');
        await page.fill('input[placeholder="Enter username"]', SMOKE_USERNAME);
        await page.fill('input[placeholder="••••••••••••"]', 'wrong-pass');
        await page.click('button:has-text("Sign In")');
        await page.waitForSelector('text=Invalid username or password');

        await page.fill('input[placeholder="••••••••••••"]', SMOKE_PASSWORD);
        await page.click('button:has-text("Sign In")');
        await page.waitForSelector('text=Dice Automation');
        await page.waitForSelector('text=AWL_1001');
        const token = await page.evaluate(() => localStorage.getItem('applywizz_token'));
        assert.ok(token, 'Expected applywizz_token in localStorage after login');
        const authHeaders = { Authorization: `Bearer ${token}` };
        const unauthStats = await fetch(`${BASE_URL}/api/stats`);
        assert.equal(unauthStats.status, 401);
        console.log('PASS: login');

        // 2. Clients & controls: search, client modal, cap-extension 409 check
        const searchInput = page.locator('input[placeholder="Search ID or email..."]');
        await searchInput.fill('AWL_1001');
        await page.waitForSelector('text=AWL_1001');
        assert.equal(await page.locator('text=AWL_1002').count(), 0);
        await searchInput.fill('');
        await page.waitForSelector('text=AWL_1002');

        await page.locator('tr:has-text("AWL_1001") button:has-text("Stats")').first().click();
        await page.waitForSelector('text=Senior Node Engineer 1');
        await page.locator('div.fixed button:has(svg.lucide-x)').first().click();

        const capRes = await fetch(`${BASE_URL}/api/run-client`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({ applywizz_id: 'AWL_1001' })
        });
        assert.equal(capRes.status, 409);
        const capBody = await capRes.json();
        assert.equal(capBody.requires_cap_extension, true);
        console.log('PASS: clients-and-controls');

        // 3. Failed Apps & Live Logs
        await page.click('nav[aria-label="Workspace Sections"] button:has-text("Failed Apps")');
        await page.waitForSelector('text=AWL_1003');
        await page.waitForSelector('text=Staff SRE');

        await page.click('nav[aria-label="Workspace Sections"] button:has-text("Live Logs")');
        await page.waitForSelector('text=Seeded verification run');
        await page.fill('input[placeholder="Filter logs..."]', 'AWL_1003');
        await page.waitForSelector('text=Application failed at submit stage');
        console.log('PASS: failed-apps-and-logs');

        // 4. Analytics & Graphs + JSON/XML export
        await page.click('nav[aria-label="Workspace Sections"] button:has-text("Graphs")');
        await page.waitForSelector('text=Daily');
        const jsonRes = await fetch(`${BASE_URL}/api/analytics/graph-data.json`, { headers: authHeaders });
        assert.equal(jsonRes.status, 200);
        const graphJson = await jsonRes.json();
        assert.equal(graphJson.summary.totalCompletedJobs, 11);
        assert.equal(graphJson.summary.totalUniqueClients, 2);
        const xmlRes = await fetch(`${BASE_URL}/api/analytics/graph-data.xml`, { headers: authHeaders });
        assert.equal(xmlRes.status, 200);
        console.log('PASS: analytics-graphs');

        // 5. Public Applications API + 422 validation
        const today = new Date().toISOString().slice(0, 10);
        const daywiseRes = await fetch(`${BASE_URL}/api/applications/daywise?applywizz_id=AWL_1001`);
        assert.equal(daywiseRes.status, 200);
        const daywiseBody = await daywiseRes.json();
        assert.equal(daywiseBody.counts[today], 10);
        const countsRes = await fetch(`${BASE_URL}/api/applications/counts?date=${today}`);
        assert.equal(countsRes.status, 200);
        const listRes = await fetch(`${BASE_URL}/api/applications?applywizz_id=AWL_1001&date=${today}`);
        assert.equal(listRes.status, 200);
        const listBody = await listRes.json();
        assert.equal(listBody.tasks.length, 10);
        assert.equal(listBody.tasks.some(t => t.is_email_received === true), true);
        const invalidRes = await fetch(`${BASE_URL}/api/applications?applywizz_id=AWL_1001&date=not-a-date`);
        assert.equal(invalidRes.status, 422);
        console.log('PASS: applications-api');

        // Logout check
        await page.click('button[title="Sign Out"]');
        await page.waitForSelector('text=Dice Login');
        console.log('PASS: logout');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (serverProc && !serverProc.killed) {
            serverProc.kill('SIGTERM');
        }
    }
}

runSmoke().catch((err) => {
    console.error('SMOKE FAILED:', err);
    process.exit(1);
});
