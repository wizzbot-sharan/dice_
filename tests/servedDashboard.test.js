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
    assert.match(javascript, /this 5 PM.{0,8}2 AM run/,
        'served dashboard should explain the operational run cap after midnight');
    const dashboardDist = path.join(__dirname, '..', 'dashboard', 'dist');
    if (fs.existsSync(path.join(dashboardDist, 'index.html'))) {
        const dashboardHtml = fs.readFileSync(path.join(dashboardDist, 'index.html'), 'utf8');
        assert.equal(html, dashboardHtml, 'tracked served HTML should match the current dashboard build');
        const distJavascriptAsset = dashboardHtml.match(/src="(\/assets\/[^"]+\.js)"/);
        assert.ok(distJavascriptAsset);
        assert.equal(javascript, fs.readFileSync(path.join(dashboardDist, distJavascriptAsset[1].slice(1)), 'utf8'),
            'tracked served JavaScript should match the current dashboard build');
    }
    const dashboardSource = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'src', 'App.jsx'), 'utf8');
    assert.doesNotMatch(dashboardSource, /reset 10-job limits to 0/,
        'fresh mode should not claim to reset the operational run cap');
});
