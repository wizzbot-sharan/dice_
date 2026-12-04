const cron = require('node-cron');

function getTargetCycleDate(date = new Date()) {
    const cycleMs = date.getTime() + (5.5 * 3600 * 1000) - (17 * 3600 * 1000);
    return new Date(cycleMs).toISOString().slice(0, 10);
}

function getIstMinutes(date) {
    return (date.getUTCHours() * 60 + date.getUTCMinutes() + 330) % 1440;
}

function isScheduledDay(date = new Date(), cronExpression = process.env.CRON_SCHEDULE) {
    if (!cronExpression) return true;
    try {
        const parsed = cron.parse(cronExpression);
        let evalDate = date;
        const minutes = getIstMinutes(date);
        // Between midnight and 2:00 AM IST, evaluate against the run's start day.
        if (minutes < 120) {
            evalDate = new Date(date.getTime() - 3 * 60 * 60 * 1000);
        }
        const istDate = new Date(evalDate.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
        const istDay = istDate.getDay();
        return parsed.dayOfWeek.includes(istDay) || (istDay === 0 && parsed.dayOfWeek.includes(7));
    } catch (e) {
        return true;
    }
}

function isWithinOperatingHours(date = new Date(), cronExpression = process.env.CRON_SCHEDULE) {
    if (!isScheduledDay(date, cronExpression)) return false;
    const minutes = getIstMinutes(date);
    return minutes >= 1020 || minutes < 120;
}

module.exports = { getTargetCycleDate, isScheduledDay, isWithinOperatingHours };
