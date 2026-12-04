const test = require('node:test');
const assert = require('node:assert/strict');

const {
    getTargetCycleDate,
    isScheduledDay,
    isWithinOperatingHours
} = require('../src/automation/schedule');

function istDate(year, month, day, hour, minute = 0) {
    return new Date(Date.UTC(year, month - 1, day, hour - 5, minute - 30));
}

test('operating window opens at 5 PM and closes at 2 AM IST', () => {
    const scheduledDay = '0 0 * * 1'; // Monday, using the existing cron convention.

    assert.equal(isWithinOperatingHours(istDate(2026, 11, 30, 16, 59), scheduledDay), false);
    assert.equal(isWithinOperatingHours(istDate(2026, 11, 30, 17), scheduledDay), true);
    assert.equal(isWithinOperatingHours(istDate(2026, 12, 1, 1, 59), scheduledDay), true);
    assert.equal(isWithinOperatingHours(istDate(2026, 12, 1, 2), scheduledDay), false);
});

test('cycle date remains the run start date across midnight IST', () => {
    const evening = istDate(2026, 11, 30, 17);
    const afterMidnight = istDate(2026, 12, 1, 0, 30);

    assert.equal(getTargetCycleDate(evening), '2026-11-30');
    assert.equal(getTargetCycleDate(afterMidnight), '2026-11-30');
});

test('ENABLE_MIDNIGHT_FLUSH=false does not extend the operating window', () => {
    const original = process.env.ENABLE_MIDNIGHT_FLUSH;
    process.env.ENABLE_MIDNIGHT_FLUSH = 'false';
    try {
        assert.equal(isWithinOperatingHours(istDate(2026, 12, 1, 2), '0 0 * * 1'), false);
    } finally {
        if (original === undefined) delete process.env.ENABLE_MIDNIGHT_FLUSH;
        else process.env.ENABLE_MIDNIGHT_FLUSH = original;
    }
});

test('scheduled-day evaluation uses the prior scheduled day after midnight', () => {
    assert.equal(isScheduledDay(istDate(2026, 12, 1, 1), '0 0 * * 1'), true);
    assert.equal(isScheduledDay(istDate(2026, 12, 2, 1), '0 0 * * 1'), false);
});
