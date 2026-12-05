const TZ_MAP = {
    IST: 'Asia/Kolkata',
    UTC: 'UTC',
    EST: 'America/New_York',
    CST: 'America/Chicago',
    PST: 'America/Los_Angeles'
};

function getTimeFilter(from, to, tzKey, startIdx = 1) {
    if (!from || !to) return { clause: "", params: [] };
    const tzName = TZ_MAP[tzKey] || 'Asia/Kolkata';
    return {
        clause: `(time AT TIME ZONE 'UTC' AT TIME ZONE $${startIdx}) >= $${startIdx + 1}::timestamp AND (time AT TIME ZONE 'UTC' AT TIME ZONE $${startIdx}) <= $${startIdx + 2}::timestamp`,
        params: [tzName, from, to]
    };
}

module.exports = { TZ_MAP, getTimeFilter };
