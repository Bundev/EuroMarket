'use strict';

const { createHash, randomBytes } = require('node:crypto');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const database = 'euromarket';
const port = 3306;
const accounts = [
    { user: 'euromarket_migrator', variable: 'DB_MIGRATION_USER', key: 'DB_MIGRATION_PASSWORD' },
    { user: 'euromarket_user', variable: 'DB_USER', key: 'DB_PASSWORD' }
];
const keys = [...accounts.map(account => account.key), 'SESSION_SECRET'];
const fail = code => { throw Object.assign(new Error(code), { rotationCode: code }); };

function decode(value) {
    if (typeof value !== 'string' || !value || value.length > 1_400_000) fail('INVALID_ENV_BUFFER');
    const bytes = Buffer.from(value, 'base64');
    const contents = bytes.toString('utf8');
    if (bytes.toString('base64') !== value || !bytes.equals(Buffer.from(contents))) fail('INVALID_ENV_BUFFER');
    return contents;
}

function config(contents) {
    const env = dotenv.parse(contents);
    if (env.DB_NAME !== database || !['localhost', '127.0.0.1', '::1'].includes(env.DB_HOST) ||
        Number(env.DB_PORT || 3306) !== port || Number(env.PORT || 3000) !== 3000 ||
        accounts.some(account => env[account.variable] !== account.user) ||
        keys.some(key => !env[key])) fail('TARGET_CONFIGURATION_MISMATCH');
    return env;
}

function replaceSecrets(contents, values) {
    const before = config(contents);
    const lines = contents.split(/(\r\n|\n|\r)/);
    for (const key of keys) {
        const assignment = new RegExp('^(\\uFEFF?[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=[ \\t]*).*$');
        const matches = [];
        for (let index = 0; index < lines.length; index += 2) {
            const match = assignment.exec(lines[index]);
            if (match) matches.push({ index, prefix: match[1] });
        }
        if (matches.length !== 1 || dotenv.parse(lines[matches[0].index])[key] !== before[key]) {
            fail('UNSUPPORTED_SECRET_ASSIGNMENT');
        }
        const { index, prefix } = matches[0];
        lines[index] = prefix + values[key];
    }
    const updated = lines.join('');
    const after = config(updated);
    if (Object.keys(before).length !== Object.keys(after).length ||
        Object.keys(before).some(key => after[key] !== (keys.includes(key) ? values[key] : before[key]))) {
        fail('UNEXPECTED_ENV_CHANGE');
    }
    return updated;
}

function nativeVerifier(password) {
    const stage1 = createHash('sha1').update(password, 'utf8').digest();
    try { return '*' + createHash('sha1').update(stage1).digest('hex').toUpperCase(); }
    finally { stage1.fill(0); }
}

async function connect(env, user, password) {
    const connection = await mysql.createConnection({
        host: env.DB_HOST, port, database, user, password, connectTimeout: 5000, multipleStatements: false
    });
    try {
        const [[target]] = await connection.query(
            'SELECT DATABASE() AS name, CURRENT_USER() AS account, @@port AS port, VERSION() AS version');
        if (target.name !== database || Number(target.port) !== port || !/MariaDB/i.test(target.version) ||
            target.account !== user + '@localhost') fail('SERVER_OR_ACCOUNT_MISMATCH');
        return connection;
    } catch (error) {
        connection.destroy();
        throw error;
    }
}

async function verifyAccounts(env) {
    for (const { user, key } of accounts) {
        const connection = await connect(env, user, env[key]);
        await connection.end();
    }
}

async function verifyPolicy(dba) {
    const [[logs]] = await dba.query('SELECT @@global.general_log AS generalLog, @@global.slow_query_log AS slowLog');
    const [plugins] = await dba.query("SELECT PLUGIN_NAME FROM information_schema.PLUGINS WHERE PLUGIN_STATUS='ACTIVE' AND (" +
        "REPLACE(UPPER(PLUGIN_TYPE), '_', ' ') IN ('AUDIT','PASSWORD VALIDATION') " +
        "OR PLUGIN_NAME IN ('simple_password_check','cracklib_password_check','password_reuse_check'))");
    if (Number(logs.generalLog) || Number(logs.slowLog) || plugins.length) fail('PASSWORD_POLICY_OR_QUERY_LOG_REQUIRES_DBA');
    const [grants] = await dba.query('SHOW GRANTS');
    if (!grants.some(row => /^GRANT ALL PRIVILEGES ON \*\.\* TO /i.test(String(Object.values(row)[0])))) {
        fail('ROOT_GLOBAL_PRIVILEGES_REQUIRED');
    }
}

async function readVerifier(dba, { user }) {
    const [[row]] = await dba.execute(
        "SELECT JSON_VALUE(Priv, '$.plugin') AS plugin, JSON_VALUE(Priv, '$.authentication_string') AS verifier, " +
        "COALESCE(JSON_LENGTH(JSON_EXTRACT(Priv, '$.auth_or')), 0) AS alternatives " +
        "FROM mysql.global_priv WHERE User = ? AND Host = 'localhost'", [user]);
    if (row?.plugin !== 'mysql_native_password' || Number(row.alternatives) ||
        !/^\*[0-9A-F]{40}$/i.test(row.verifier || '')) fail('ACCOUNT_AUTHENTICATION_REQUIRES_DBA');
    return row.verifier.toUpperCase();
}

async function withRoot(env, password, job) {
    if (typeof password !== 'string' || !password) fail('ROOT_PASSWORD_REQUIRED');
    const dba = await connect(env, 'root', password);
    try {
        const [[lock]] = await dba.execute('SELECT GET_LOCK(?, 0) AS acquired', ['euromarket-backup:' + database]);
        if (Number(lock.acquired) !== 1) fail('DATABASE_BACKUP_OR_MIGRATION_BUSY');
        await verifyPolicy(dba);
        return await job(dba);
    } finally {
        await dba.end();
    }
}

async function run({ task, rootPassword, original, desired }) {
    const source = decode(original);
    const before = config(source);
    if (task === 'prepare') {
        await withRoot(before, rootPassword, async dba => {
            await verifyAccounts(before);
            for (const account of accounts) {
                if (await readVerifier(dba, account) !== nativeVerifier(before[account.key])) {
                    fail('CURRENT_CREDENTIAL_MISMATCH');
                }
            }
        });
        const values = Object.fromEntries(keys.map(key => [key, randomBytes(48).toString('base64url')]));
        return { desired: Buffer.from(replaceSecrets(source, values)).toString('base64') };
    }

    const updated = decode(desired);
    const after = config(updated);
    const values = Object.fromEntries(keys.map(key => [key, after[key]]));
    if (keys.some(key => !/^[A-Za-z0-9_-]{64}$/.test(after[key]) || before[key] === after[key]) ||
        new Set(Object.values(values)).size !== keys.length || replaceSecrets(source, values) !== updated) {
        fail('INVALID_RECOVERY_VALUES');
    }
    if (task === 'verify') {
        await verifyAccounts(after);
        return {};
    }
    if (task !== 'converge') fail('INVALID_TASK');

    return withRoot(after, rootPassword, async dba => {
        const pending = [];
        // Verify both accounts first. A password outside this snapshot is never overwritten.
        for (const account of accounts) {
            const current = await readVerifier(dba, account);
            const planned = nativeVerifier(after[account.key]);
            if (current === planned) continue;
            if (current !== nativeVerifier(before[account.key])) fail('UNEXPECTED_ACCOUNT_PASSWORD_STATE');
            pending.push({ account, planned });
        }
        for (const { account, planned } of pending) {
            await dba.query("SET PASSWORD FOR ?@'localhost' = ?", [account.user, planned]);
            const verified = await connect(after, account.user, after[account.key]);
            await verified.end();
        }
        await verifyAccounts(after);
        return { changed: pending.length };
    });
}

async function main() {
    if (process.stdin.isTTY || process.stdout.isTTY) fail('PRIVATE_PIPE_REQUIRED');
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
        length += chunk.length;
        if (length > 3_000_000) fail('INPUT_TOO_LARGE');
        chunks.push(chunk);
    }
    const result = await run(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    process.stdout.write(JSON.stringify({ ok: true, ...result }));
}

main().catch(error => {
    // SQL, driver errors and stack traces may contain authentication data.
    const code = error.rotationCode || (/^[A-Z][A-Z0-9_]{2,60}$/.test(error.code || '') ? error.code : 'ROTATION_FAILED');
    process.stdout.write(JSON.stringify({ ok: false, code }));
    process.exitCode = 1;
});
