const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const multer = require('multer');
const sharp = require('sharp');
const db = require('../config/db');

const root = path.resolve(process.env.CARRIER_LOGO_STORAGE_ROOT || path.resolve(__dirname, '../public/images/carriers'));
const fallback = '/images/carriers/parcel.svg';
const validFile = file => typeof file === 'string' && /^[a-f0-9]{32}\.webp$/.test(file);
const url = file => validFile(file) ? '/images/carriers/' + file : fallback;

const upload = multer({ storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024, files: 1, fields: 12, fieldSize: 2048, parts: 14 } }).single('logo');

async function save(file) {
    let result;
    try {
        const input = sharp(file.buffer, { failOn: 'warning', limitInputPixels: 1024 * 1024 });
        const meta = await input.metadata();
        if (!['png','webp'].includes(meta.format) || (meta.pages || 1) !== 1 ||
            !meta.width || !meta.height || meta.width > 1024 || meta.height > 1024) throw new Error();
        result = await input.resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
    } catch {
        throw Object.assign(new Error('Загрузите статичный PNG или WebP размером до 1024 × 1024 пикселей.'), { status: 400 });
    }
    const name = crypto.randomBytes(16).toString('hex') + '.webp';
    try {
        await fs.writeFile(path.join(root, name), result, { flag: 'wx' });
    } catch (error) {
        if (error.code !== 'EEXIST') await fs.unlink(path.join(root, name)).catch(() => {});
        throw error;
    }
    return name;
}

async function removeUnused(file) {
    if (!validFile(file)) return;
    const [[used]] = await db.execute('SELECT 1 FROM delivery_carriers WHERE logo_file=?', [file]);
    if (!used) await fs.unlink(path.join(root, file)).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

function serve(req,res,next) {
    if (!process.env.CARRIER_LOGO_STORAGE_ROOT || !validFile(req.params.file)) return next();
    res.sendFile(req.params.file,{root,dotfiles:'deny',cacheControl:false},error=>{
        if (error?.status === 404) return next();
        if (error) next(error);
    });
}

module.exports = { root, fallback, url, upload, save, removeUnused, serve };
