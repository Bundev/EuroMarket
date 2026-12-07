const fs = require('node:fs');
const path = require('node:path');
const { split } = require('../services/migrationSql');

module.exports = async function applyMigrations(connection, selectedFiles, { through = Infinity } = {}) {
    const [[selected]] = await connection.query('SELECT DATABASE() AS name');
    if (selected.name !== 'euromarket_test') throw new Error('Migrations in tests require euromarket_test');
    const directory = path.join(__dirname, '../database/migrations');
    const files = selectedFiles ?? fs.readdirSync(directory).filter(name => name.endsWith('.sql') && Number(name.split('_')[0]) <= through).sort();
    for (const file of files) {
        const statements=split(fs.readFileSync(path.join(directory,file),'utf8'));
        for(const statement of statements)await connection.query(statement);
    }
};
