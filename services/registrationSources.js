const sourceLabels = Object.freeze({
    google: 'Google',
    bing: 'Bing',
    facebook: 'Facebook',
    instagram: 'Instagram',
    telegram: 'Telegram',
    tiktok: 'TikTok',
    other: 'registrationOtherSite',
    direct: 'registrationDirect',
    referral: 'registrationReferral',
    campaign: 'registrationCampaign',
    unknown: 'registrationUnknown'
});

const tagLabels = Object.freeze({
    utm_source: 'registrationUtmSource',
    utm_medium: 'registrationUtmMedium',
    utm_campaign: 'registrationUtmCampaign',
    utm_content: 'registrationUtmContent',
    utm_term: 'registrationUtmTerm'
});

function tag(value) {
    if (typeof value !== 'string' || value.length > 80) return '';
    const clean = value.trim().normalize('NFC');
    // Store short advertising labels. URLs, emails, control characters and long tokens are excluded.
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.\-]{0,79}$/u.test(clean) ||
        /(?:\bwww\.|\b(?:bearer|password|secret|token)\b|\b[\da-f]{24,}\b|^\d{7,}$|[\w-]{40,})/iu.test(clean)) return '';
    return clean;
}

function tagsFrom(input) {
    const tags = {};
    for (const key of Object.keys(tagLabels)) {
        const value = tag(Object.hasOwn(input, key) ? input[key] : null);
        if (value) tags[key] = value;
    }
    return tags;
}

function code(value) {
    if (typeof value !== 'string' || value.length > 24) return '';
    const normalized = value.trim().toUpperCase();
    return /^EM[23456789A-HJ-NP-Z]{10}$/.test(normalized) ? normalized : '';
}

function domainSource(hostname) {
    if (/(?:^|\.)google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(hostname)) return 'google';
    if (/(?:^|\.)bing\.com$/.test(hostname)) return 'bing';
    if (/(?:^|\.)(?:facebook\.com|fb\.com)$/.test(hostname)) return 'facebook';
    if (/(?:^|\.)instagram\.com$/.test(hostname)) return 'instagram';
    if (/(?:^|\.)(?:telegram\.org|telegram\.me|t\.me)$/.test(hostname)) return 'telegram';
    if (/(?:^|\.)tiktok\.com$/.test(hostname)) return 'tiktok';
    return null;
}

function touch(tags, referer, ownHosts, referral) {
    if (referral) return { source: 'referral', tags };
    const medium = tags.utm_medium?.toLowerCase();
    const taggedSource = tags.utm_source?.toLowerCase();
    if (tags.utm_campaign || /^(?:cpc|ppc|cpm|display|ads|paid(?:[ _-].+)?)$/.test(medium || '')) {
        return { source: 'campaign', tags };
    }
    if (taggedSource && ['google', 'bing', 'facebook', 'instagram', 'telegram', 'tiktok'].includes(taggedSource)) {
        return { source: taggedSource, tags };
    }
    if (Object.keys(tags).length) return { source: 'campaign', tags };
    if (!referer) return { source: 'direct', tags };
    try {
        if (typeof referer !== 'string' || referer.length > 2048) return { source: 'unknown', tags };
        const url = new URL(referer);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { source: 'unknown', tags };
        const host = url.hostname.toLowerCase().replace(/\.$/, '');
        if (ownHosts.includes(host)) return null;
        return { source: domainSource(host) || 'other', tags };
    } catch {
        return { source: 'unknown', tags };
    }
}

function decode(value) {
    if (!value) return null;
    const data = typeof value === 'string' ? JSON.parse(value) : value;
    return Object.hasOwn(sourceLabels, data.source) ? data : null;
}

module.exports = { sourceLabels, tagLabels, tag, tagsFrom, code, touch, decode };
