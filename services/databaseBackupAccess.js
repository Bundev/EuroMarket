function allowedAdminIds(value = process.env.DB_BACKUP_ADMIN_IDS || '') {
    return new Set(value.split(',').map(id => id.trim()).filter(id => /^[1-9]\d*$/.test(id)));
}

module.exports = { allowedAdminIds };
