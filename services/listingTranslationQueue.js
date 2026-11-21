const db = require('../config/db');
const { fingerprint, detect } = require('../models/translations.model');
const { valid } = require('./i18n');

// An adapter must provide a privacy-reviewed preparation step before translation is enabled.
async function runBatch(adapter, limit = 3) {
    if (!adapter || typeof adapter.prepare !== 'function' || typeof adapter.translate !== 'function' ||
        !/^[a-z0-9-]{1,32}$/.test(adapter.name) || adapter.name === 'manual') return 0;
    const [jobs] = await db.execute(
        "SELECT listing_id,locale FROM listing_translations WHERE status='pending' ORDER BY listing_id,locale LIMIT ?",
        [Math.max(1,Math.min(Number.isInteger(limit) ? limit : 3,5))]);
    let processed = 0;
    for (const job of jobs) {
        if (!valid(job.locale)) continue;
        const connection = await db.getConnection();
        const lock = 'em:translation:' + job.listing_id + ':' + job.locale;
        let locked = false;
        try {
            const [[row]] = await connection.execute('SELECT GET_LOCK(?,0) AS acquired',[lock]);
            locked = Boolean(row.acquired);
            if (!locked) continue;
            const [[source]] = await connection.execute(
                `SELECT l.title,l.description,t.source_hash,t.source_locale FROM listing_translations t
                 JOIN listings l ON l.id=t.listing_id JOIN users u ON u.id=l.user_id AND u.status='active'
                 WHERE t.listing_id=? AND t.locale=? AND t.status='pending' AND l.status='active'
                   AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))`,
                [job.listing_id,job.locale]);
            if (!source) continue;
            const params = [job.listing_id,job.locale,source.source_hash];
            const condition = " WHERE listing_id=? AND locale=? AND source_hash=? AND status='pending'";
            if (fingerprint(source) !== source.source_hash) {
                await connection.execute("UPDATE listing_translations SET status='outdated'" + condition,params);
                continue;
            }
            let translated;
            try {
                const payload = await adapter.prepare({ title:source.title,description:source.description,
                    from:source.source_locale || detect(source.title + ' ' + source.description),to:job.locale });
                if (payload) translated = await adapter.translate(payload,{ signal:AbortSignal.timeout(8000) });
            } catch { /* Save the status without logging payloads or provider errors. */ }
            if (translated && typeof translated.title === 'string' && translated.title.trim() && translated.title.length <= 200 &&
                typeof translated.description === 'string' && translated.description.length <= 12000) {
                await connection.execute(
                    "UPDATE listing_translations SET title=?,description=?,provider=?,status='ready',translated_at=CURRENT_TIMESTAMP(3)" + condition,
                    [translated.title,translated.description,adapter.name,...params]);
            } else {
                await connection.execute("UPDATE listing_translations SET status='failed',provider=?" + condition,[adapter.name,...params]);
            }
            processed++;
        } finally {
            let reusable = true;
            if (locked) {
                try { await connection.execute('SELECT RELEASE_LOCK(?)',[lock]); }
                catch { reusable = false; }
            }
            if (reusable) connection.release();
            else connection.destroy();
        }
    }
    return processed;
}

module.exports = { runBatch };
