const express = require('express');
const path = require('node:path');
const router = express.Router();
const compression = require('compression');
const { versionFor } = require('../services/assetVersions');
const compress = compression({ level: 4 });

// Never mount all of public: legacy uploads must not bypass the image handler,
// including with encoded slashes/backslashes on Windows.
for (const directory of ['css', 'js', 'images']) {
    router.use('/' + directory, compress, express.static(path.resolve(__dirname, '../public', directory), {
        dotfiles: 'deny', index: false, redirect: false, maxAge: 0,
        setHeaders(res, filename) {
            const version = versionFor(filename);
            if (res.app.locals.immutableAssets && version && res.req.query.v === version) res.setHeader('Cache-Control','public, max-age=31536000, immutable');
        }
    }));
}
module.exports = router;
