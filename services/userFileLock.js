const db = require('../config/db');

async function withUserFileLock(work, existingConnection) {
    const connection = existingConnection || await db.getConnection();
    const key = 'euromarket-user-files:' + process.env.DB_NAME;
    let acquired = false;
    let destroyed = false;
    try {
        try {
            const [[result]] = await connection.execute('SELECT GET_LOCK(?, 2) AS acquired',[key]);
            acquired = result.acquired === 1;
        } catch (error) {
            destroyed = true;
            connection.destroy();
            throw error;
        }
        if (!acquired) throw Object.assign(new Error('userFileBackupBusy'),{key:'userFileBackupBusy',status:503});
        return await work();
    } finally {
        try {
            if (acquired) {
                const [[result]] = await connection.execute('SELECT RELEASE_LOCK(?) AS released',[key]);
                if (result.released !== 1) throw new Error('USER_FILE_LOCK_LOST');
            }
        } catch (error) {
            destroyed = true;
            connection.destroy();
            throw error;
        } finally {
            if (!existingConnection && !destroyed) connection.release();
        }
    }
}

module.exports = withUserFileLock;
