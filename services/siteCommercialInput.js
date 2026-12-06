const fail = (status = 400, key = 'checkRequestParameters') => {
    throw Object.assign(new Error(key), {status,key});
};

function text(value, max, min = 0) {
    if (value == null && !min) return '';
    if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) fail();
    const clean = value.trim();
    if (clean.length < min || clean.length > max) fail();
    return clean;
}

function choice(value, choices, optional = false) {
    if (optional && (value == null || value === '')) return null;
    if (!choices.includes(value)) fail();
    return value;
}

function id(value, optional = false) {
    if (optional && (value == null || value === '')) return null;
    if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || Number(value)>4294967295) fail();
    return Number(value);
}

function key(value) {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) fail();
    return value;
}

function url(value, required = false) {
    const candidate = text(value,500,required?1:0);
    if (!candidate) return '';
    if (!/^https:\/\//i.test(candidate) || /[\\\s]/u.test(candidate)) fail();
    let parsed;
    try { parsed = new URL(candidate); } catch { fail(); }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || parsed.href.length>500) fail();
    return parsed.href;
}

function contact(body) {
    const email = text(body.email,254,3);
    const phone = text(body.phone,40);
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || (phone && !/^\+?[\d() .-]{5,40}$/.test(phone))) fail();
    return {name:text(body.name,120,2),email,phone:phone || null};
}

function utc(value, withTime = false) {
    if (typeof value !== 'string' || !(withTime ? /^\d{4}-\d\d-\d\dT\d\d:\d\d$/ : /^\d{4}-\d\d-\d\d$/).test(value)) fail();
    const date = new Date(value + (withTime ? ':00Z' : 'T00:00:00Z'));
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,value.length) !== value || value < '2000') fail();
    return new Date(date);
}

function amount(value) {
    const clean = text(value,13);
    if (clean && !/^\d{1,10}(?:\.\d{1,2})?$/.test(clean)) fail();
    return clean || null;
}

module.exports = { fail, text, choice, id, key, url, contact, utc, amount };
