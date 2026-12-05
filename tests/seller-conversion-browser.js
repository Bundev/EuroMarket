const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');

module.exports=async function sellerScreenshots(origin,admin) {
    const executable=process.env.CHROME_BIN||path.join(process.env.LOCALAPPDATA,'Google','Chrome','Application','chrome.exe');
    await fs.access(executable);
    const out=path.join(__dirname,'../docs/seller-conversion-screenshots');
    await fs.mkdir(out,{recursive:true});
    const profile=path.join(os.tmpdir(),'em-seller-funnel-'+randomUUID());
    const chrome=spawn(executable,['--headless=new','--no-first-run','--hide-scrollbars','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
        {windowsHide:true,stdio:'ignore'});
    let socket;
    try {
        let port;
        for(let i=0;i<100&&!port;i++){
            port=await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').then(data=>Number(data.split('\n')[0]),()=>null);
            if(!port)await delay(80);
        }
        assert.ok(port,'Chrome DevTools port was not created');
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
        await once(socket,'open');
        const pending=new Map();
        let seq=0;
        socket.onmessage=event=>{
            const msg=JSON.parse(event.data), task=pending.get(msg.id);
            if(!task)return;
            clearTimeout(task.timer);
            pending.delete(msg.id);
            if(msg.error)task.reject(new Error(msg.error.message));
            else task.resolve(msg.result);
        };
        const send=(method,params={})=>new Promise((resolve,reject)=>{
            const id=++seq;
            pending.set(id,{resolve,reject,timer:setTimeout(()=>{pending.delete(id);reject(new Error('Chrome timed out: '+method));},8000)});
            socket.send(JSON.stringify({id,method,params}));
        });
        async function evaluate(expression) {
            const result=await send('Runtime.evaluate',{expression,returnByValue:true});
            assert.ok(!result.exceptionDetails,result.exceptionDetails?.text);
            return result.result.value;
        }
        async function until(condition) {
            for(let i=0;i<90;i++){
                const value=await evaluate(condition).catch(()=>false);
                if(value)return value;
                await delay(75);
            }
            throw new Error('Browser condition timed out: '+condition);
        }
        async function load(width,lang) {
            await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<768});
            await send('Page.navigate',{url:origin+'/seller-funnel-fixture/'+admin+'?screen=1&lang='+lang});
            const viewport=await until("document.readyState==='complete'&&document.documentElement.lang==="+JSON.stringify(lang)+
                "&&!!document.querySelector('#seller-conversion[open] progress')&&({width:innerWidth,scroll:document.documentElement.scrollWidth})");
            assert.equal(viewport.width,width);
            assert.ok(viewport.scroll<=width,'Page overflow at '+width+' px');
        }
        async function shot(name,width,height) {
            const y=await evaluate("Math.max(0,Math.floor(document.querySelector('#seller-conversion').getBoundingClientRect().top+scrollY-10))");
            const image=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y,width,height,scale:1}});
            await fs.writeFile(path.join(out,name+'.png'),Buffer.from(image.data,'base64'));
        }
        for(const [width,lang] of [[320,'de'],[390,'uk'],[768,'pl'],[1024,'ru'],[1440,'ru'],[1920,'de']])await load(width,lang);
        await send('Page.navigate',{url:origin+'/admin?period=7'});
        await until("document.readyState==='complete'&&!!document.querySelector('#seller-conversion[data-seller-url] summary')");
        await evaluate("document.querySelector('#seller-conversion summary').click(); true");
        await until("location.search.includes('seller_open=1')&&!!document.querySelector('#seller-conversion[open] progress')");
        await load(1440,'ru');
        await shot('desktop-1440',1440,1110);
        await load(390,'uk');
        await shot('mobile-390',390,1820);
        console.log('Seller conversion in Chrome: six widths, four languages, opening and screenshots passed.');
    } finally {
        socket?.close();
        chrome.kill();
    }
};
