const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const publicDirectory = path.join(__dirname, '..', 'public');

test('served dashboard references existing assets and has no Azure job sync control', () => {
    const html = fs.readFileSync(path.join(publicDirectory, 'index.html'), 'utf8');
    const javascriptAsset = html.match(/src="(\/assets\/[^\"]+\.js)"/);
    const stylesheetAsset = html.match(/href="(\/assets\/[^\"]+\.css)"/);

    assert.ok(javascriptAsset, 'served dashboard should reference a JavaScript asset');
    assert.ok(stylesheetAsset, 'served dashboard should reference a stylesheet asset');

    const javascriptPath = path.join(publicDirectory, javascriptAsset[1].slice(1));
    const stylesheetPath = path.join(publicDirectory, stylesheetAsset[1].slice(1));
    assert.ok(fs.existsSync(javascriptPath), `missing served JavaScript asset: ${javascriptAsset[1]}`);
    assert.ok(fs.existsSync(stylesheetPath), `missing served stylesheet asset: ${stylesheetAsset[1]}`);

    const javascript = fs.readFileSync(javascriptPath, 'utf8');
    assert.doesNotMatch(javascript, /Sync Azure Jobs|Azure Sync Complete|\/api\/sync-scraped-jobs/);
});
