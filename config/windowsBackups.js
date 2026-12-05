const { spawnSync } = require('node:child_process');
const { realpathSync } = require('node:fs');
const path = require('node:path');
const { allowedAdminIds } = require('../services/databaseBackupAccess');

module.exports = function configureWindowsBackups({ cli = false } = {}) {
    if (process.platform !== 'win32') return true;
    delete process.env.DB_BACKUP_WINDOWS_ACL_VERIFIED;
    if (!cli && !allowedAdminIds().size) return false;

    const project = path.resolve(__dirname, '..');
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const checked = spawnSync(shell, [
        '-NoProfile','-NonInteractive','-File',path.join(project,'scripts','start-with-backups.ps1'),'-CheckOnly','-Json'
    ], { encoding:'utf8', windowsHide:true, timeout:15000 });

    if (checked.status !== 0) {
        const reason = checked.stderr?.trim().split(/\r?\n/,1)[0] || checked.error?.code || 'PowerShell';
        console.error('Резервное копирование недоступно. Проверка Windows завершилась ошибкой. '+reason);
        return false;
    }

    try {
        const { directory, dump } = JSON.parse(checked.stdout);
        const storage = realpathSync(directory);
        const relative = path.relative(realpathSync(path.join(project,'public')),storage);
        if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..'+path.sep))) {
            console.error('Резервное копирование недоступно. Каталог расположен внутри public.');
            return false;
        }
        process.env.DB_BACKUP_DIR = storage;
        process.env.MARIADB_DUMP_BIN = dump;
        process.env.DB_BACKUP_WINDOWS_ACL_VERIFIED = '1';
        return true;
    } catch {
        console.error('Резервное копирование недоступно. Не удалось прочитать проверенные параметры каталога и mariadb-dump.');
        return false;
    }
};
