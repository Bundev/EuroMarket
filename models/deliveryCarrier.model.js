const { translate } = require('../services/i18n');
const db = require('../config/db');
const { mutate } = require('./admin.model');
const { removeUnused, save: saveLogo } = require('../services/carrierLogos');
const logError = require('../services/logError');
const withUserFileLock = require('../services/userFileLock');

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function countries() {
    const [rows] = await db.query('SELECT code,name,is_active FROM countries ORDER BY name,code');
    return rows;
}

async function origins(ids, connection = db) {
    if (!ids.length) return [];
    const [rows] = await connection.query(`SELECT o.carrier_id,o.country_code,o.supports_international,c.name
        FROM delivery_carrier_origins o LEFT JOIN countries c ON c.code=o.country_code
        WHERE o.carrier_id IN (?) AND o.is_active=1 ORDER BY c.name,o.country_code`, [ids]);
    return rows;
}

async function list({ search, country, status, requestedPage }) {
    const where = [], params = [];
    if (search) {
        where.push("(p.name LIKE ? ESCAPE '!' OR p.code LIKE ? ESCAPE '!')");
        const pattern = '%' + search.replace(/[!%_]/g, '!$&') + '%';
        params.push(pattern, pattern);
    }
    if (status) { where.push('p.is_active=?'); params.push(status === 'active' ? 1 : 0); }
    if (country) {
        where.push('(p.is_universal=1 OR EXISTS (SELECT 1 FROM delivery_carrier_origins o WHERE o.carrier_id=p.id AND o.country_code=? AND o.is_active=1))');
        params.push(country);
    }
    const from = 'FROM delivery_carriers p' + (where.length ? ' WHERE ' + where.join(' AND ') : '');
    const [[count]] = await db.execute('SELECT COUNT(*) AS total ' + from, params);
    const totalPages = Math.max(1, Math.ceil(Number(count.total) / 20));
    const page = Math.min(requestedPage, totalPages);
    const [items] = await db.execute('SELECT p.* ' + from + ' ORDER BY p.name,p.id LIMIT 20 OFFSET ?', [...params, (page - 1) * 20]);
    const byId = new Map(items.map(item => [item.id, { ...item, origins: [] }]));
    for (const row of await origins(items.map(item => item.id))) byId.get(row.carrier_id).origins.push(row);
    return { items: [...byId.values()], page, totalPages };
}

async function get(id, connection = db, lock = false) {
    const [[row]] = await connection.execute('SELECT * FROM delivery_carriers WHERE id=?' + (lock ? ' FOR UPDATE' : ''), [id]);
    if (!row) fail(404, 'Перевозчик не найден.');
    return { ...row, origins: await origins([id], connection) };
}

async function save(actor, id, input, file) {
    const creating = !id;
    id ??= input.key.replaceAll('-', '');
    let nextLogo, oldLogo;
    try {
        await mutate(actor, creating ? 'carrier_create' : 'carrier_update', 0,
            translate('ru', 'carrierAuditReason', { id }), input.key, async connection => {
            const before = creating ? null : await get(id, connection, true);
            if (before && Number(before.version) !== input.version) fail(409, 'Справочник изменился. Откройте актуальную версию.');
            if (before?.is_universal && input.origins.length) fail(400, 'Универсальные варианты доступны для всех стран.');
            if (!before?.is_universal && !input.origins.length) fail(400, 'Выберите хотя бы одну страну.');
            if (input.origins.length) {
                const codes = input.origins.map(origin => origin.code);
                const [found] = await connection.query('SELECT code,is_active FROM countries WHERE code IN (?)', [codes]);
                const current = new Set(before?.origins.map(item => item.country_code));
                if (found.length !== codes.length || found.some(row => !row.is_active && !current.has(row.code))) {
                    fail(400, 'Выберите существующие активные страны.');
                }
            }
            oldLogo = before?.logo_file;
            if (file) nextLogo = await saveLogo(file);
            const logo = nextLogo || (input.removeLogo ? null : oldLogo || null);
            if (creating) {
                await connection.execute('INSERT INTO delivery_carriers(id,name,custom_code,logo_file,is_active) VALUES (?,?,?,?,?)',
                    [id,input.name,input.code,logo,input.active]);
            } else {
                await connection.execute('UPDATE delivery_carriers SET name=?,custom_code=?,logo_file=?,is_active=?,version=version+1 WHERE id=?',
                    [input.name,input.code,logo,input.active,id]);
                await connection.execute('UPDATE delivery_carrier_origins SET is_active=0 WHERE carrier_id=?', [id]);
            }
            if (input.origins.length) {
                await connection.query(`INSERT INTO delivery_carrier_origins(carrier_id,country_code,supports_international,is_active) VALUES ?
                    ON DUPLICATE KEY UPDATE supports_international=VALUES(supports_international),is_active=1`,
                [input.origins.map(item => [id,item.code,item.international,1])]);
            }
            return { before, after: { id, name: input.name, code: input.code, logo_file: logo, is_active: input.active, origins: input.origins } };
        });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') fail(409, 'Код перевозчика уже используется или действие уже обработано.');
        throw error;
    } finally {
        for (const file of [oldLogo, nextLogo]) await removeUnused(file).catch(error => logError('Ошибка очистки логотипа:', error));
    }
    return id;
}

module.exports = { countries, list, get, save: (...args) => withUserFileLock(()=>save(...args)) };
