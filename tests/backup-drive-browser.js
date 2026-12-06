const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');

module.exports=async({origin,cookie})=>{
    const directory=process.env.DRIVE_BACKUP_SCREENSHOTS;
    await fs.mkdir(directory,{recursive:true});
    const profile=await fs.mkdtemp(join(tmpdir(),'euromarket-backup-drive-chrome-'));
    const chrome=spawn(process.env.CHROME_BIN,['--headless=new','--no-first-run','--hide-scrollbars','--remote-debugging-port=0',
        '--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
    let socket;
    async function waitFor(action) {
        for(let count=0;count<120;count++){
            const result=await action().catch(()=>null);
            if(result)return result;
            await delay(100);
        }
        throw Error('Chrome screenshot fixture timed out');
    }
    try{
        const port=await waitFor(async()=>(await fs.readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]);
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        socket=new WebSocket(targets.find(item=>item.type==='page').webSocketDebuggerUrl);
        await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
        const pending=new Map();
        let number=0;
        const send=(method,params={})=>new Promise((resolve,reject)=>{
            pending.set(++number,{resolve,reject});
            socket.send(JSON.stringify({id:number,method,params}));
        });
        socket.onmessage=event=>{
            const value=JSON.parse(event.data), task=pending.get(value.id);
            if(!task)return;
            pending.delete(value.id);
            if(value.error)task.reject(new Error(value.error.message));
            else task.resolve(value.result);
        };
        const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
        const separator=cookie.indexOf('=');
        await send('Network.setCookie',{name:cookie.slice(0,separator),value:decodeURIComponent(cookie.slice(separator+1)),url:origin});
        for(const width of [390,1440]){
            await send('Emulation.setDeviceMetricsOverride',{width,height:width<500?850:1050,deviceScaleFactor:1,mobile:width<500});
            await send('Page.navigate',{url:origin+'/admin/backups'});
            await waitFor(()=>evaluate('document.readyState==="complete" && !!document.querySelector("#drive-settings")'));
            assert.ok(await evaluate('document.querySelector("#drive-settings").textContent.includes("admin@example.invalid")'));
            assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'));
            await evaluate('document.querySelector("#drive-settings").open=true');
            if(width===390)await evaluate('window.scrollTo({top:document.querySelector("#drive-settings").getBoundingClientRect().top+scrollY-120,behavior:"instant"})');
            const {data}=await send('Page.captureScreenshot',{format:'png'});
            await fs.writeFile(join(directory,width===390?'mobile.png':'settings.png'),Buffer.from(data,'base64'));
        }
        await evaluate('document.querySelector("#drive-settings").open=false');
        await evaluate('(()=>{const a=document.querySelector(".backup-actions-menu a[href*=drive]");const menu=a.closest(".backup-actions-menu");menu.previousElementSibling.scrollIntoView({block:"center"});menu.previousElementSibling.click();})()');
        assert.ok(await evaluate('!!document.querySelector(".backup-actions-menu:popover-open")'));
        const {data}=await send('Page.captureScreenshot',{format:'png'});
        await fs.writeFile(join(directory,'cloud-actions.png'),Buffer.from(data,'base64'));
        console.log('Chrome verified Drive settings and action menu at 390 and 1440px.');
    }finally{
        socket?.close();
        chrome.kill();
    }
};
