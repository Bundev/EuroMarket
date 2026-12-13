const { createHash, randomUUID } = require('node:crypto');
const sharp = require('sharp');
const db = require('../config/db');
const { defaultSiteName, keys, translate } = require('./i18n');

const assets = {
    logo: { label: 'brandLogo', width: 720, height: 192, extension: 'webp', mime: 'image/webp' },
    mobileLogo: { label: 'brandMobileLogo', width: 360, height: 144, extension: 'webp', mime: 'image/webp' },
    favicon: { label: 'brandFavicon', width: 64, height: 64, extension: 'png', mime: 'image/png' },
    socialImage: { label: 'brandSocialImage', width: 1200, height: 630, extension: 'jpg', mime: 'image/jpeg' }
};
const networks = { facebook: 'Facebook', instagram: 'Instagram', telegram: 'Telegram', tiktok: 'TikTok', youtube: 'YouTube' };
const hosts = { facebook: ['facebook.com'], instagram: ['instagram.com'], telegram: ['t.me', 'telegram.me'],
    tiktok: ['tiktok.com'], youtube: ['youtube.com', 'youtu.be'] };

// Existing public policy and help routes. Keep this list in sync with their route definitions.
const footerPages = new Set(['/', '/privacy', '/support', '/support/new']);

function footerUrl(value, network) {
    if (typeof value !== 'string' || value.length > 500 || /[\\\p{Cc}]/u.test(value)) return null;
    const candidate = value.trim();
    if (!network && candidate.startsWith('/')) {
        const match = /^(\/(?:[a-z]+(?:\/[a-z]+)*\/?)?)(#[a-z0-9_-]+)?$/i.exec(candidate);
        return match && footerPages.has(match[1].replace(/\/$/, '') || '/') ? candidate : null;
    }
    if (!/^https:\/\//i.test(candidate)) return null;
    try {
        const url = new URL(candidate);
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
        if (network && (!hosts[network].some(host => url.hostname === host || url.hostname.endsWith('.' + host)) || url.pathname === '/')) return null;
        return url.href;
    } catch { return null; }
}

const maxFileSize = 2 * 1024 ** 2;
const defaults = { name: defaultSiteName, shortName: defaultSiteName, slogans: {}, images: {}, social: {}, termsUrl: null };
let lastKnown = defaults;
const publicBrand = require('./publicCache').createCache('branding and footer', { limit:1, ttl:15000 });
const publicRead = () => publicBrand.get('settings',read);
const filePattern = /^[a-f0-9]{64}\.(webp|png|jpg)$/;
const fail = (key, status = 400) => Object.assign(new Error(key), { status });

const decode = settings => typeof settings === 'string' ? JSON.parse(settings) : settings;

function unpack(row) {
    return { revision: row?.id || 0, configured: Boolean(row?.settings), available: Boolean(row),
        ...defaults, ...(row?.settings ? decode(row.settings) : {}) };
}

async function read() {
    try {
        const [[row]] = await db.query('SELECT id, settings FROM site_branding_revisions ORDER BY id DESC LIMIT 1');
        lastKnown = unpack(row);
        return lastKnown;
    } catch (error) {
        if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
        lastKnown = unpack();
        return lastKnown;
    }
}

function imageUrl(branding, slot) {
    const file = branding.images[slot];
    return filePattern.test(file || '') ? '/site-brand/' + file : null;
}

function slogan(branding, language, fallbackLanguage) {
    return branding.slogans[language] || branding.slogans[fallbackLanguage] || translate(language, 'brandDefaultSlogan');
}

function text(value, length, required = false) {
    if (!required && value === undefined) return '';
    if (typeof value !== 'string' || /[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)) throw fail('brandInvalidText');
    const normalized = value.normalize('NFC').trim();
    if ((required && !normalized) || [...normalized].length > length) throw fail('brandInvalidText');
    return normalized;
}

async function encode(file, slot) {
    const { width, height, extension } = assets[slot];
    let contents;
    try {
        const { fileTypeFromBuffer } = await import('file-type');
        const type = await fileTypeFromBuffer(file.buffer);
        if (!type || !['image/jpeg', 'image/png', 'image/webp'].includes(type.mime)) throw new Error();
        const input = sharp(file.buffer, { failOn: 'warning', limitInputPixels: 12_000_000, sequentialRead: true });
        const meta = await input.metadata();
        if (!['jpeg', 'png', 'webp'].includes(meta.format) || (meta.pages || 1) !== 1 ||
            !meta.width || !meta.height || meta.width * meta.height > 12_000_000 || Math.max(meta.width, meta.height) > 4096) throw new Error();
        input.rotate().resize({ width, height, fit: 'inside', withoutEnlargement: true }).timeout({ seconds: 10 });
        contents = await (extension === 'webp' ? input.webp({ quality: 88 }) :
            extension === 'png' ? input.png() : input.flatten({ background: '#ffffff' }).jpeg({ quality: 88 })).toBuffer();
    } catch {
        throw fail('brandInvalidImage');
    }
    return { file: createHash('sha256').update(contents).digest('hex') + '.' + extension, contents };
}

function readRevision(value) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 4294967295) throw fail('brandStale', 409);
    return Number(value);
}

async function change(actor, operation, revision, { fields, files, restoreId } = {}) {
    const expected = readRevision(revision);
    const replacements = {};
    let next;
    if (operation === 'save') {
        next = { name: text(fields.name, 120, true), shortName: text(fields.shortName, 32, true),
            slogans: Object.fromEntries(keys.map(locale => [locale, text(fields['slogan_' + locale], 160)])), images: {} };
        const fieldErrors = {};
        for (const key of [...Object.keys(networks), 'terms']) {
            const field = 'footer_' + key;
            const value = fields[field];
            const terms = key === 'terms';
            if (value !== undefined && (typeof value !== 'string' || (value.trim() && !footerUrl(value, terms ? null : key)))) {
                fieldErrors[field] = terms ? 'footerInvalidPageLink' : 'footerInvalidLink';
            }
        }
        if (Object.keys(fieldErrors).length) throw Object.assign(fail(Object.values(fieldErrors)[0]), { fieldErrors });
        for (const slot of Object.keys(assets)) {
            if (files[slot]) replacements[slot] = await encode(files[slot][0], slot);
            if (fields['remove_' + slot] !== undefined && fields['remove_' + slot] !== '1') throw fail('brandInvalidImage');
        }
    }
    const target = operation === 'restore' ? readRevision(restoreId) : null;
    const { mutate } = require('../models/admin.model');
    await mutate(actor, 'site_branding_' + operation, 0, 'brandSettingsTitle', randomUUID(), async connection => {
        // All changes lock the initial revision before reading the newest revision.
        await connection.query('SELECT id FROM site_branding_revisions WHERE id=1 FOR UPDATE');
        const [[row]] = await connection.query('SELECT id,settings FROM site_branding_revisions ORDER BY id DESC LIMIT 1 FOR UPDATE');
        if (row.id !== expected) throw fail('brandStale', 409);
        const before = unpack(row);
        if (operation === 'save') {
            next.social = Object.fromEntries(Object.keys(networks).map(key =>
                [key, footerUrl(fields['footer_' + key] ?? before.social[key], key)]));
            next.termsUrl = footerUrl(fields.footer_terms ?? before.termsUrl);
            for (const slot of Object.keys(assets)) {
                const replacement = replacements[slot];
                if (replacement) {
                    await connection.execute('INSERT INTO site_branding_assets (file_name,contents) VALUES (?,?) ON DUPLICATE KEY UPDATE file_name=file_name',
                        [replacement.file, replacement.contents]);
                    next.images[slot] = replacement.file;
                } else if (!fields['remove_' + slot] && before.images[slot]) next.images[slot] = before.images[slot];
            }
        } else if (operation === 'restore') {
            const [[saved]] = await connection.execute('SELECT settings FROM site_branding_revisions WHERE id=?', [target]);
            if (!saved) throw fail('brandStale', 404);
            next = saved.settings ? decode(saved.settings) : defaults;
        } else {
            next = defaults;
        }
        const [result] = await connection.execute('INSERT INTO site_branding_revisions(settings,actor_id,operation) VALUES (?,?,?)',
            [JSON.stringify(next), actor, operation]);
        return { before, after: { revision: result.insertId, restoredFrom: target, ...next } };
    });
    publicBrand.invalidate();
}

async function history(requestedPage) {
    const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM site_branding_revisions');
    const totalPages = Math.max(1, Math.ceil(total / 30));
    const page = Math.max(1, Math.min(totalPages, Number(requestedPage) || 1));
    const [rows] = await db.query(`SELECT r.id,JSON_UNQUOTE(JSON_EXTRACT(r.settings,'$.name')) AS name,
        r.created_at,r.operation,u.name AS actor FROM site_branding_revisions r LEFT JOIN users u ON u.id=r.actor_id
        ORDER BY r.id DESC LIMIT 30 OFFSET ?`, [(page - 1) * 30]);
    return { rows, page, totalPages };
}

async function serve(req, res, next) {
    const file = req.params.file;
    const match = filePattern.exec(file);
    if (!match) return res.sendStatus(404);
    const mime = Object.values(assets).find(asset => asset.extension === match[1]).mime;
    try {
        const [[row]] = await db.execute('SELECT contents FROM site_branding_assets WHERE file_name=?', [file]);
        if (!row) return res.sendStatus(404);
        res.set('Cache-Control', 'public, max-age=31536000, immutable').type(mime).send(row.contents);
    } catch (error) {
        if (error.code === 'ER_NO_SUCH_TABLE') return res.sendStatus(404);
        next(error);
    }
}

module.exports = { assets, networks, footerUrl, maxFileSize, defaults, read, publicRead, cached: () => lastKnown, imageUrl, slogan, change, history, serve, fail };
