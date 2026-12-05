const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function verifyBrowser(origin, admin, owner) {
    const executable = process.env.CHROME_BIN || path.join(process.env.LOCALAPPDATA || '',
        'Google', 'Chrome', 'Application', process.platform === 'win32' ? 'chrome.exe' : 'chrome');
    await fs.access(executable);
    const output = path.resolve(__dirname, '../docs/referral-screenshots');
    await fs.mkdir(output, { recursive: true });
    const profile = path.join(os.tmpdir(), 'em-referral-chrome-' + randomUUID());
    const chrome = spawn(executable, ['--headless=new','--no-sandbox','--disable-gpu-sandbox','--use-angle=swiftshader',
        '--no-first-run','--hide-scrollbars','--remote-debugging-port=0','--user-data-dir=' + profile, 'about:blank'],
    { windowsHide:true, stdio:'ignore' });
    let connection;
    try {
        const portFile = path.join(profile, 'DevToolsActivePort');
        let port;
        for (let attempt = 0; attempt < 100 && !port; attempt++) {
            port = await fs.readFile(portFile,'utf8').then(data => Number(data.split('\n')[0]), () => null);
            if (!port) await delay(100);
        }
        assert.ok(port, 'Chrome DevTools did not start');
        const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
        connection = new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
        await new Promise((resolve,reject) => {
            connection.addEventListener('open',resolve,{once:true});
            connection.addEventListener('error',reject,{once:true});
        });
        const waiting = new Map();
        const errors = [];
        let sequence = 0;
        connection.addEventListener('message',event=>{
            const message = JSON.parse(event.data);
            if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
            const callback = waiting.get(message.id);
            if (!callback) return;
            waiting.delete(message.id);
            if (message.error) callback.reject(new Error(message.error.message));
            else callback.resolve(message.result);
        });
        function command(method, params = {}) {
            return new Promise((resolve,reject)=>{
                const id = ++sequence;
                const timer = setTimeout(()=>{
                    waiting.delete(id);
                    reject(new Error('Chrome timeout: ' + method));
                }, 8000);
                waiting.set(id,{
                    resolve: value => { clearTimeout(timer); resolve(value); },
                    reject: error => { clearTimeout(timer); reject(error); }
                });
                connection.send(JSON.stringify({id,method,params}));
            });
        }
        const execute = async (expression, userGesture = false) => {
            const response = await command('Runtime.evaluate',{expression,returnByValue:true,userGesture});
            assert.ok(!response.exceptionDetails, expression);
            return response.result.value;
        };
        async function open(actor, target, lang, width) {
            await command('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<768});
            await command('Page.navigate',{url:origin+'/referral-fixture/'+actor.key+
                '?lang='+lang+'&next='+encodeURIComponent(target)});
            const location = JSON.stringify(target);
            let metrics;
            for (let attempt=0; attempt<60; attempt++) {
                await delay(100);
                const response = await command('Runtime.evaluate',{
                    expression:`document.readyState==='complete' && location.pathname+location.search===${location}
                        && ({width:innerWidth,scroll:document.documentElement.scrollWidth,lang:document.documentElement.lang})`,
                    returnByValue:true
                });
                metrics = response.result.value;
                if (metrics?.lang===lang) break;
            }
            assert.equal(metrics?.lang,lang,target);
            assert.equal(metrics.width,width,target);
            assert.ok(metrics.scroll<=width, target + ' overflows at ' + width + ' (' + lang + '): ' + metrics.scroll);
        }
        const save = async (filename, clip) => {
            const screenshot = await command('Page.captureScreenshot',{format:'png',...(clip ? { clip, captureBeyondViewport:true } : {})});
            await fs.writeFile(path.join(output,filename+'.png'), Buffer.from(screenshot.data,'base64'));
        };
        await command('Runtime.enable');
        await command('Page.enable');
        await command('Network.setCookie',{name:'em_analytics_consent',value:'no',url:origin+'/',sameSite:'Lax'});
        for (const width of [320,390,768,1024,1440,1920]) {
            for (const lang of ['ru','uk','pl','de']) {
                await open(admin, '/admin/referrals?tab=codes', lang, width);
                if (width===1440 && lang==='ru') await save('admin-codes-desktop');
                await open(owner, '/referrals', lang, width);
                assert.ok(await execute("document.querySelector('.referral-qr img')?.naturalWidth>100"));
                if (width===390 && lang==='uk') {
                    await execute("window.scrollTo(0,document.querySelector('main.referral-personal').getBoundingClientRect().top+scrollY-12); true");
                    await delay(150);
                    await save('account-mobile');
                    await execute("document.querySelector('[data-referral-copy]').click(); true", true);
                    for (let attempt=0; attempt<20; attempt++) {
                        if (await execute("Boolean(document.querySelector('[data-referral-feedback]').textContent)")) break;
                        await delay(50);
                    }
                    assert.ok(await execute("Boolean(document.querySelector('[data-referral-feedback]').textContent)"));
                }
                if (width===1440 && lang==='ru') await save('account-desktop');
            }
        }
        await open(admin, '/admin/referrals', 'uk', 390);
        const adminHeight = await execute('document.documentElement.scrollHeight');
        await save('admin-mobile',{x:0,y:0,width:390,height:adminHeight,scale:1});
        await open(admin, '/admin/referrals', 'ru', 1440);
        await save('admin-desktop');
        await open(admin, '/admin/referrals?tab=settings','ru',1440);
        await save('admin-settings-desktop');
        await open(admin, '/admin','ru',1440);
        const sourceTop = await execute("document.querySelector('#registration-report-heading').getBoundingClientRect().top + scrollY");
        await save('registration-sources-desktop',{x:0,y:Math.max(0,sourceTop-16),width:1440,height:900,scale:1});
        assert.deepEqual(errors, []);
        console.log('Chrome: referral pages checked at 320, 390, 768, 1024, 1440 and 1920 px in ru, uk, pl and de.');
    } finally {
        connection?.close();
        chrome.kill();
    }
};
