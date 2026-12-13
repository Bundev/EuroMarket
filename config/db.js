const mysql = require('mysql2/promise');
const pools = require('./poolOptions');

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    ...pools.application
});

require('../services/performanceMetrics').observePool(pool);
module.exports = pool;
