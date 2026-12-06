const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {spawn} = require('node:child_process');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {setTimeout:delay} = require('node:timers/promises');

module.exports = async function verify({origin,admin}) {
    const output=process.env.SITE_INFO_SCREENSHOTS;
    await fs.mkdir(output,{recursive:true});
    const profile=await fs.mkdtemp(join(tmpdir(),'euromarket-commerce-chrome-'));
    const chrome=spawn(process.env.CHROME_BIN,['--headless=new','--no-first-run','--hide-scrollbars','--remote-debugging-port=0',
        '--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
    let socket;
    async function waitFor(work) {
        for(let attempt=0;attempt<150;attempt++){
            const result=await work().catch(()=>null);
            if(result) return result;
            await delay(100);
        }
        throw new Error('Chrome did not reach the required state');
    }
    try {
        const port=await waitFor(async()=>(await fs.readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]);
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
        await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
        const calls=new Map();
        let id=0;
        socket.onmessage=event=>{
            const result=JSON.parse(event.data);
            if(!calls.has(result.id))return;
            const {resolve,reject}=calls.get(result.id);
            calls.delete(result.id);
            if(result.error)reject(new Error(result.error.message));
            else resolve(result.result);
        };
        const send=(method,params={})=>new Promise((resolve,reject)=>{
            calls.set(++id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));
        });
        const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
        async function navigate(path,width) {
            await send('Emulation.setDeviceMetricsOverride',{width,height:width<600?850:1000,mobile:width<600,deviceScaleFactor:1});
            await send('Page.navigate',{url:origin+path});
            await waitFor(async()=>await evaluate('location.pathname + location.search === '+JSON.stringify(path)+' && document.readyState==="complete" && !!document.querySelector("main h1")'));
        }
        async function screenshot(name) {
            const size=await send('Page.getLayoutMetrics');
            const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
                clip:{x:0,y:0,width:size.cssLayoutViewport.clientWidth,height:name.endsWith('-mobile') ? size.cssLayoutViewport.clientHeight : Math.min(size.cssContentSize.height,2500),scale:1}});
            await fs.writeFile(join(output,name+'.png'),Buffer.from(data,'base64'));
        }
        for(const page of ['about','contacts','advertising','partners']){
            for(const width of [320,390,768,1024,1440,1920]){
                await navigate('/uk/'+page,width);
                const data=await evaluate('({overflow:document.documentElement.scrollWidth>innerWidth+1,breadcrumbs:document.querySelectorAll(".site-breadcrumbs").length,width:innerWidth})');
                assert.equal(data.breadcrumbs,1,JSON.stringify(data));
                assert.equal(data.overflow,false,page+' '+width);
                if(width===1440 || width===390&&page==='contacts')await screenshot(page+(width===390?'-mobile':''));
            }
        }
        const separator=admin.indexOf('=');
        await send('Network.setCookie',{name:admin.slice(0,separator),value:decodeURIComponent(admin.slice(separator+1)),url:origin});
        for(const [page,path] of [['advertising','/admin/advertising?tab=campaigns'],['partners','/admin/partners?tab=requests'],['information','/admin/information-pages'],['contacts','/admin/support?contact=1']]){
            await navigate(path,1440);
            await screenshot('admin-'+page);
        }
        console.log('Chrome checked 24 public layouts and captured nine screenshots.');
    } finally {
        socket?.close();
        chrome.kill();
    }
};
