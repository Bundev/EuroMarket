const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {setTimeout:delay} = require('node:timers/promises');

module.exports = async function browserCheck(origin,admin,country) {
    const executable=process.env.CHROME_BIN || path.join(process.env.LOCALAPPDATA,'Google','Chrome','Application','chrome.exe');
    await fs.access(executable);
    const output=path.resolve(__dirname,'../docs/catalog-analytics-screenshots');
    await fs.mkdir(output,{recursive:true});
    const profile=path.join(os.tmpdir(),'em-catalog-chrome-'+randomUUID());
    const chrome=spawn(executable,['--headless=new','--no-first-run','--hide-scrollbars',
        '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
    let socket;
    try{
        let port;
        for(let i=0;i<100&&!port;i++){
            port=await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').then(data=>Number(data.split('\n')[0]),()=>null);
            if(!port)await delay(100);
        }
        assert.ok(port,'Chrome did not start');
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
        await new Promise((resolve,reject)=>{
            socket.addEventListener('open',resolve,{once:true});
            socket.addEventListener('error',reject,{once:true});
        });
        const pending=new Map(), exceptions=[];
        let seq=0;
        socket.addEventListener('message',event=>{
            const reply=JSON.parse(event.data);
            if(reply.method==='Runtime.exceptionThrown')exceptions.push(reply.params.exceptionDetails.text);
            const request=pending.get(reply.id);
            if(!request)return;
            clearTimeout(request.timer);
            pending.delete(reply.id);
            if(reply.error)request.reject(new Error(reply.error.message));
            else request.resolve(reply.result);
        });
        const send=(method,params={})=>new Promise((resolve,reject)=>{
            const id=++seq;
            const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Chrome timed out: '+method));},8000);
            pending.set(id,{timer,resolve,reject});
            socket.send(JSON.stringify({id,method,params}));
        });
        async function evaluate(expression){
            const reply=await send('Runtime.evaluate',{expression,returnByValue:true});
            assert.ok(!reply.exceptionDetails,expression);
            return reply.result.value;
        }
        async function until(expression){
            for(let i=0;i<65;i++){
                await delay(100);
                const value=await evaluate(expression).catch(error=>{
                    if(/context|navigat/i.test(error.message))return false;
                    throw error;
                });
                if(value)return value;
            }
            throw new Error('Browser condition timed out: '+expression);
        }
        async function open(width,lang){
            await send('Emulation.setDeviceMetricsOverride',{width,height:980,deviceScaleFactor:1,mobile:width<768});
            await send('Page.navigate',{url:origin+'/catalog-fixture/'+admin+'?screen=1&lang='+lang});
            const state=await until(`document.readyState==='complete' && location.pathname==='/admin' &&
                location.search.includes('catalog_country=${country}') && document.documentElement.lang==='${lang}' &&
                document.querySelector('[data-catalog-form]') && ({width:innerWidth,scroll:document.documentElement.scrollWidth})`);
            assert.equal(state.width,width);
            assert.ok(state.scroll<=width,'Horizontal page overflow at '+width+'px in '+lang);
        }
        async function save(name, selector, width, height){
            const element=await evaluate(`(() => { const r=document.querySelector('${selector}').getBoundingClientRect();
                return {y:Math.max(0,Math.floor(r.top+scrollY-14)), height:Math.ceil(r.height)}; })()`);
            const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
                clip:{x:0,y:element.y,width,height:Math.min(height,element.height+25),scale:1}});
            await fs.writeFile(path.join(output,name+'.png'),Buffer.from(shot.data,'base64'));
        }
        await send('Page.enable');
        await send('Runtime.enable');
        for(const width of [320,390,768,1024,1440,1920]) {
            for(const lang of ['ru','uk','pl','de'])await open(width,lang);
        }
        await open(1440,'ru');
        await evaluate(`window.catalogPageMarker=true;
            document.querySelector('#catalog-trends').open=true;
            const field=document.querySelector('[name="catalog_metric"]:not([type=hidden])');
            field.value='searches';field.dispatchEvent(new Event('change',{bubbles:true}));true`);
        await until(`location.search.includes('catalog_metric=searches') && document.querySelector('#catalog-trends').open &&
            document.querySelector('#catalog-trends canvas')?.width>0`);
        assert.equal(await evaluate('window.catalogPageMarker'),true,'Filter changed without navigating');
        assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
        await evaluate("document.querySelector('#catalog-zero-results').open=true; true");
        await until("document.querySelector('#catalog-zero-results canvas')?.width>0");
        await save('zero-results-desktop','#catalog-zero-results',1440,1120);
        await evaluate("document.querySelector('#catalog-demand-details').open=true; true");

        await open(390,'uk');
        await evaluate("document.querySelector('#catalog-zero-results').open=true; true");
        await until("document.querySelector('#catalog-zero-results canvas')?.width>0");
        assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
        await save('zero-results-mobile','#catalog-zero-results',390,1450);
        assert.deepEqual(exceptions,[]);
        console.log('Chrome: 320, 390, 768, 1024, 1440 and 1920 px, ru/uk/pl/de, live filters and charts passed.');
    }finally{
        socket?.close();
        chrome.kill();
    }
};
