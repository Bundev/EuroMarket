const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {join,resolve}=require('node:path');
const {tmpdir}=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');

module.exports=async function capture({origin,admin,landing}){
    const output=resolve(__dirname,'../docs/seo-screenshots');
    await fs.mkdir(output,{recursive:true});
    const profile=await fs.mkdtemp(join(tmpdir(),'avizo-seo-region-chrome-'));
    const browser=process.env.CHROME_BIN || 'C:\\Users\\PC\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
    const chrome=spawn(browser,['--headless=new','--no-sandbox','--disable-gpu-sandbox','--no-first-run',
        '--hide-scrollbars','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
    let socket;
    async function until(read){
        for(let attempt=0;attempt<150;attempt++){
            const value=await read().catch(()=>null);
            if(value)return value;
            await delay(100);
        }
        throw new Error('Chrome did not reach the expected state');
    }
    try {
        const port=await until(async()=>(await fs.readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]);
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
        await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
        let seq=0;
        const pending=new Map();
        socket.onmessage=event=>{
            const response=JSON.parse(event.data),call=pending.get(response.id);
            if(!call)return;
            pending.delete(response.id);
            if(response.error)call.reject(new Error(response.error.message));
            else call.resolve(response.result);
        };
        const call=(method,params={})=>new Promise((resolve,reject)=>{
            pending.set(++seq,{resolve,reject});
            socket.send(JSON.stringify({id:seq,method,params}));
        });
        const evaluate=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
        async function navigate(path,width){
            await call('Emulation.setDeviceMetricsOverride',{width,height:width<768?850:1000,mobile:width<768,deviceScaleFactor:1});
            await call('Page.navigate',{url:origin+path});
            await until(()=>evaluate('location.pathname + location.search === '+JSON.stringify(path)+
                ' && document.readyState === "complete" && document.querySelector("h1") !== null'));
            assert.equal(await evaluate('innerWidth'),width,'Incorrect Chrome viewport');
            assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),path+' overflows at '+width);
        }
        async function save(name){
            const {data}=await call('Page.captureScreenshot',{format:'png'});
            await fs.writeFile(join(output,'stage3-'+name+'.png'),Buffer.from(data,'base64'));
        }
        for(const width of [320,390,768,1024,1440,1920]){
            await navigate('/uk'+landing,width);
            if(width===390 || width===1440)await save(width===390?'regional-page-mobile':'regional-page');
        }
        const equals=admin.indexOf('=');
        await call('Network.setCookie',{name:admin.slice(0,equals),value:decodeURIComponent(admin.slice(equals+1)),url:origin});
        for(const tab of ['regions','audit']){
            await navigate('/admin/seo?tab='+tab,1440);
            await save(tab);
        }
        console.log('SEO screenshots:',output);
    }finally{
        socket?.close();
        chrome.kill();
    }
};
