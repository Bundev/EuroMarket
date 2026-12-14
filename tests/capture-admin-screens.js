const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {existsSync,readFileSync,writeFileSync}=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const {join}=require('node:path');
const {spawn}=require('node:child_process');
async function captureScreens(url,directory,selector='.seo-engines-workspace'){
    const chrome=process.env.CHROME_BIN||'C:/Users/PC/AppData/Local/Google/Chrome/Application/chrome.exe';
    const profile=join(require('node:os').tmpdir(),'seo-engine-'+randomUUID());
    const browser=spawn(chrome,['--headless=new','--no-first-run','--disable-background-networking',
        '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
        {windowsHide:true,stdio:'ignore'});
    let socket,commands=0;
    const failure=new Promise((_,reject)=>browser.once('error',reject));
    try{
        await Promise.race([failure,(async()=>{
            const portFile=join(profile,'DevToolsActivePort');
            for(let tries=0;tries<50&&!existsSync(portFile);tries++)await delay(150);
            const port=Number(readFileSync(portFile,'utf8').split('\n')[0]);
            const [page]=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(5000)})).json();
            socket=new WebSocket(page.webSocketDebuggerUrl);
            await new Promise((resolve,reject)=>{
                socket.addEventListener('open',resolve,{once:true});
                socket.addEventListener('error',reject,{once:true});
            });
            function send(method,params={}){
                const id=++commands;
                return new Promise((resolve,reject)=>{
                    const listener=event=>{
                        const reply=JSON.parse(event.data);
                        if(reply.id!==id)return;
                        clearTimeout(timer);
                        socket.removeEventListener('message',listener);
                        if(reply.error)reject(new Error(reply.error.message));else resolve(reply.result);
                    };
                    const timer=setTimeout(()=>{
                        socket.removeEventListener('message',listener);
                        reject(new Error('Chrome timeout: '+method));
                    },12000);
                    socket.addEventListener('message',listener);
                    socket.send(JSON.stringify({id,method,params}));
                });
            }
            await send('Emulation.setDeviceMetricsOverride',{width:1440,height:2200,deviceScaleFactor:1,mobile:false});
            await send('Page.navigate',{url});
            let ready=false;
            for(let attempts=0;attempts<40&&!ready;attempts++){
                const result=await send('Runtime.evaluate',{expression:'document.readyState==="complete" && !!document.querySelector('+JSON.stringify(selector)+')'});
                ready=result.result.value;
                if(!ready)await delay(100);
            }
            assert.equal(ready,true,'Admin page loaded in Chrome');
            for(const [name,width,height] of [['desktop',1440,2200],[null,320,1500],['mobile',390,1950]]){
                await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<768});
                const sizes=(await send('Runtime.evaluate',{expression:'[innerWidth,document.documentElement.clientWidth,document.documentElement.scrollWidth]',returnByValue:true})).result.value;
                assert.equal(sizes[0],width,'Viewport width');
                assert.equal(sizes[2],sizes[1],'No horizontal page overflow at '+width);
                if(name){
                    const screenshot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
                    writeFileSync(join(directory,name+'.png'),Buffer.from(screenshot.data,'base64'));
                }
            }
        })()]);
    }finally{socket?.close();browser.kill();}
}

module.exports=captureScreens;
