const dayMs = 86400000;
const correctionPrefix = require('./i18n').translate('ru','modCorrectionNotification',{reason:''});
const kindLabels = {message:'messages',listing_status:'listingStatus',deal:'accountDeals',review:'adminReviews',account:'account',support:'supportTitle',system:'notifications'};
const statusLabels = {draft:'listingDraft',active:'listingActive',pending_review:'listingInReview',rejected:'listingRejected',sold:'sold',archived:'listingArchived'};

function presentation(item, localized, tr, restricted) {
    const { id, text, category, event_key: key, link, account_notice: account, support_notice: support } = item;
    let icon = category || 'system';
    let heading = tr(kindLabels[category] || 'notifications');
    let title = '';
    let body = localized;
    const approved = /^Объявление «(.*)» одобрено и опубликовано\.$/su.exec(text);
    const rejected = /^Объявление №[0-9]+ отклонено\. Причина: ([\s\S]+)$/u.exec(text);
    const message = /^Новое сообщение по объявлению «(.*)»$/su.exec(text);
    const status = /^(?:Статус объявления «(.*)» изменён:|Объявление «(.*)»:)[ ]+([a-z_]+)(?:\. (.*))?$/su.exec(text);
    if (key?.startsWith('chat-report:') || key?.startsWith('chat-review:')) {
        heading = tr('chatSafetyHelp');
    } else if (key?.startsWith('security:')) {
        heading = tr('securityTitle');
    } else if (key?.startsWith('email-reminder:')) {
        heading = tr('emailStatus');
    } else if (category === 'account') {
        icon = account === '/profile' ? 'restored' : 'blocked';
        heading = tr(icon === 'restored' ? 'accountBlockRestoredNotice' : 'accountBlockCreatedNotice');
        if (heading === body) body = '';
    } else if (category === 'listing_status' && approved) {
        icon = 'approved'; heading = tr('modApproved'); title = approved[1];
        body = tr('listingApprovedPublished');
    } else if (category === 'listing_status' && rejected) {
        icon = 'rejected'; heading = tr('listingRejected'); body = tr('reason') + ': ' + rejected[1];
    } else if (key?.startsWith('listing-review:') && text.startsWith(correctionPrefix)) {
        icon = 'correction'; heading = tr('modCorrection');
    } else if (category === 'message' && message) {
        heading = tr('notificationNewMessage'); title = message[1]; body = '';
    } else if (category === 'listing_status' && status && Object.hasOwn(statusLabels,status[3])) {
        title = status[1] || status[2]; body = tr(statusLabels[status[3]]);
        const suffix = status[4];
        const restriction = 'Ограничение публикации: ';
        if (suffix?.startsWith(restriction)) body += ' · ' + tr('listingRestrictionLabel') + ' ' + suffix.slice(restriction.length);
        else if (suffix === 'Ограничение публикации снято') body += ' · ' + tr('publicationRestrictionRemoved');
        else if (suffix) body += ' · ' + suffix;
    }
    const direct = restricted ? account === '/account-restriction' ? account : /^\/support\/[1-9]\d*$/.test(support) ? support : null : null;
    const open = !restricted && (link === '/profile' || link === '/profile/email' || link === '/profile/security' || link === '/my-listings' || link === '/referrals' || link === '/support/new' || link === '/admin/security/anti-fraud?tab=queue' ||
        /^\/(?:messages|listings|deals|my-purchases|disputes|offers|support|admin\/support)\/[1-9]\d*$/.test(link) ||
        /^\/users\/[1-9]\d*\/reviews$/.test(link));
    return { id,type:item.type,text:body,created_at:item.created_at,read_at:item.read_at,
        heading,title,icon,href:direct || (open ? '/notifications/'+id+'/open' : null),open:Boolean(open) };
}

function groups(items, locale, now = Date.now()) {
    const relative = new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
    const heading = new Intl.DateTimeFormat(locale,{timeZone:'UTC',dateStyle:'long'});
    const full = new Intl.DateTimeFormat(locale,{timeZone:'UTC',dateStyle:'medium',timeStyle:'long'});
    const grouped = new Map();
    for (const item of items) {
        const instant = new Date(item.created_at);
        if (!Number.isFinite(instant.getTime())) continue;
        const age = Math.max(0,now - instant);
        const offset = Math.floor(instant/dayMs)-Math.floor(now/dayMs);
        const day = instant.toISOString().slice(0,10);
        if (!grouped.has(day)) grouped.set(day,{day,label:offset===0||offset===-1?relative.format(offset,'day'):heading.format(instant),items:[]});
        const time = age<60000?relative.format(0,'second'):age<3600000?relative.format(-Math.floor(age/60000),'minute'):
            age<dayMs?relative.format(-Math.floor(age/3600000),'hour'):heading.format(instant);
        grouped.get(day).items.push({...item,time,full:full.format(instant),iso:instant.toISOString()});
    }
    return [...grouped.values()].sort((a,b)=>b.day.localeCompare(a.day));
}

module.exports = { kindLabels,presentation,groups };
