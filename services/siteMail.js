const nodemailer = require('nodemailer');
const { domainToASCII } = require('node:url');
const db = require('../config/db');
const branding = require('./siteBranding');
const { translate } = require('./i18n');

function address(value) {
    if (typeof value !== 'string' || value.length > 255 || !/^[^\s@<>(),;:"\\\[\]]+@[^\s@<>(),;:"\\\[\]]+$/u.test(value)) return false;
    const [local, domain] = value.split('@');
    return Buffer.byteLength(local) <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(domainToASCII(domain));
}
const escapeHtml = text => String(text).replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function settings() {
    const { SMTP_HOST: host, SMTP_PORT: rawPort, SMTP_FROM_EMAIL: from, SMTP_FROM_NAME: name,
        SMTP_USER: user, SMTP_PASSWORD: pass, SMTP_SECURE: secureMode } = process.env;
    const port = Number(rawPort || 587);
    const secure = secureMode === 'true' || (!secureMode && port === 465);
    const configured = /^[a-z0-9.-]+$/i.test(host || '') && Number.isInteger(port) && port > 0 && port <= 65535 &&
        address(from) && (!name || !/[\r\n\0]/.test(name)) && Boolean(user) === Boolean(pass) &&
        (!secureMode || ['true','false'].includes(secureMode));
    return { configured, host: /^[a-z0-9.-]+$/i.test(host || '') ? host : '', port, from: address(from) ? from : '',
        name: name && !/[\r\n\0]/.test(name) ? name : '', secure };
}

function transport() {
    const config = settings();
    // Even if a developer shell loads SMTP credentials, tests never contact SMTP.
    if (process.env.NODE_ENV === 'test' || !config.configured) throw Object.assign(new Error('Mail unavailable'), { code: 'NOT_CONFIGURED' });
    return nodemailer.createTransport({
        host: config.host, port: config.port, secure: config.secure, requireTLS: !config.secure,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
        connectionTimeout: 7000, greetingTimeout: 7000, socketTimeout: 12000,
        disableFileAccess: true, disableUrlAccess: true
    });
}

async function recordError(operation, error) {
    const reason = ({
        NOT_CONFIGURED: 'not_configured', EAUTH: 'authentication', ETLS: 'tls', ESOCKET: 'connection',
        ECONNECTION: 'connection', ETIMEDOUT: 'timeout', EDNS: 'dns', EENVELOPE: 'recipient', EMESSAGE: 'message'
    })[error?.code] || 'delivery';
    await db.execute('INSERT INTO email_delivery_errors(operation,reason) VALUES (?,?)', [operation, reason]);
    return reason;
}

function render({ to, language, brand, origin, code }) {
    const t = key => translate(language, key, { siteName: brand.name });
    const subject = t(code ? 'emailCodeSubject' : 'emailTestSubject');
    const message = t(code ? 'emailCodeText' : 'emailTestBody');
    const footer = code ? t('emailIgnoreCode') : '';
    const image = branding.imageUrl(brand, 'logo');
    const safeOrigin = typeof origin === 'string' && origin.startsWith('https://') ? new URL(origin).origin : '';
    const mark = image && safeOrigin
        ? '<img src="' + escapeHtml(new URL(image, safeOrigin).href) + '" alt="' + escapeHtml(brand.name) + '" width="150" style="display:block;width:auto;max-width:150px;max-height:42px;height:auto">'
        : '<strong style="color:#1d4ed8;font-size:24px">' + escapeHtml(brand.name) + '</strong>';
    const html = '<!doctype html><html lang="' + escapeHtml(language) + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
        escapeHtml(subject) + '</title></head><body style="margin:0;background:#f3f6fa;color:#182b45;font-family:Arial,sans-serif">' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #dbe4ef;border-radius:14px"><tr><td style="padding:26px">' +
        mark + '<h1 style="margin:22px 0 12px;font-size:22px">' + escapeHtml(subject) + '</h1><p style="line-height:1.5">' +
        escapeHtml(message) + '</p>' + (code ? '<p style="margin:20px 0;padding:14px;background:#eef4ff;color:#184da6;text-align:center;font:bold 28px monospace;letter-spacing:.28em">' +
        escapeHtml(code) + '</p><p style="font-size:14px;color:#52637a">' + escapeHtml(footer) + '</p>' : '') +
        '</td></tr></table></td></tr></table></body></html>';
    return { to, subject, html, text: [brand.name, message, code, footer].filter(Boolean).join('\n\n') };
}

function security({to,language,brand,key,url}){
    const subject=translate(language,key,{siteName:brand.name});
    const title=escapeHtml(brand.name);
    const body=escapeHtml(subject);
    const link=url?'<p><a href="'+escapeHtml(url)+'">'+escapeHtml(translate(language,'securityNewPassword'))+'</a></p>':'';
    const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'+
        '<body style="background:#f3f6fa;color:#182b45;font-family:Arial,sans-serif"><main style="max-width:520px;margin:24px auto;padding:20px;background:#fff">'+
        '<strong style="color:#1d4ed8">'+title+'</strong><p>'+body+'</p>'+link+'</main></body></html>';
    return {to,subject,text:[brand.name,subject,url].filter(Boolean).join('\n\n'),html,brandName:brand.name};
}
async function send(message, mock) {
    if (!address(message.to)) throw Object.assign(new Error('Invalid recipient'), { code: 'EENVELOPE' });
    if (mock && process.env.NODE_ENV === 'test') return mock(message);
    const config = settings();
    const result = await transport().sendMail({ ...message, from: { name: config.name || message.brandName, address: config.from } });
    if (!result.accepted.length) throw Object.assign(new Error('Recipient rejected'), { code: 'EENVELOPE' });
}

async function verify(mock) {
    if (mock && process.env.NODE_ENV === 'test') return mock();
    await transport().verify();
}

module.exports = { address, settings, render, security, send, verify, recordError };
