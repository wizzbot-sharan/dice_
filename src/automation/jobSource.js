function buildFreshJobsQuery(clientId = null) {
    const clientFilter = clientId === null ? '' : 'AND d.applywizz_id = $1';
    return {
        sql: `
            SELECT d.url, d.applywizz_id, d.title as job_name, d.company,
                   COALESCE(cred.selected_email, c.company_email) as email_id,
                   cred.dice_password as custom_password
            FROM dice_scraped_jobs d
            JOIN clients_additional_info c ON d.applywizz_id = c.applywizz_id
            LEFT JOIN dicev2_client_credentials cred ON d.applywizz_id = cred.applywizz_id
            WHERE d.scraped_at > NOW() - INTERVAL '24 hours'
              ${clientFilter}
              AND d.applywizz_id NOT IN (SELECT applywizz_id FROM trigger_client WHERE status = 'purged')
              AND d.applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)
              AND NOT EXISTS (
                  SELECT 1 FROM dicev2_applied_jobs a
                  WHERE a.url = d.url AND a.applywizz_id = d.applywizz_id
              );
        `,
        params: clientId === null ? [] : [clientId]
    };
}

module.exports = { buildFreshJobsQuery };
