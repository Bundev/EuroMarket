const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');

module.exports=async function verify({origin,adminCookie}){
    const directory=process.env.HOME_SLIDER_SCREENSHOTS;
    await fs.mkdir(directory,{recursive:true});
    const profile=await fs.mkdtemp(join(tmpdir(),'euromarket-home-slider-chrome-'));
    const chrome=spawn(process.env.CHROME_BIN,['--headless=new','--no-first-run','--hide-scrollbars','--remote-debugging-port=0',
        '--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
    let socket;
    async function until(action){
        for(let count=0;count<140;count++){
            const value=await action().catch(()=>null);
            if(value)return value;
            await delay(100);
        }
        throw Error('Chrome slider fixture timed out');
    }
    try{
        const port=await until(async()=>(await fs.readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]);
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        socket=new WebSocket(targets.find(item=>item.type==='page').webSocketDebuggerUrl);
        await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
        const waiting=new Map();
        let counter=0;
        const send=(method,params={})=>new Promise((resolve,reject)=>{
            waiting.set(++counter,{resolve,reject});
            socket.send(JSON.stringify({id:counter,method,params}));
        });
        socket.onmessage=event=>{
            const value=JSON.parse(event.data), task=waiting.get(value.id);
            if(!task)return;
            waiting.delete(value.id);
            if(value.error)task.reject(new Error(value.error.message));
            else task.resolve(value.result);
        };
        const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
        const selected="Array.from(document.querySelectorAll('[data-slide]')).findIndex(node=>node.classList.contains('is-current'))";
        async function navigate(url,width,admin=false){
            await send('Emulation.setDeviceMetricsOverride',{width,height:width<768?850:1030,deviceScaleFactor:1,mobile:width<768});
            await send('Emulation.setTouchEmulationEnabled',{enabled:width<768});
            await send('Page.navigate',{url:origin+url});
            await until(()=>evaluate('document.readyState==="complete" && location.pathname+location.search==='+JSON.stringify(url)+
                (admin?' && !!document.querySelector("[data-slider-order]")':' && !!document.querySelector(".is-current img")')));
            if(!admin)await until(()=>evaluate('document.querySelector(".is-current img")?.naturalWidth>0'));
        }
        const shot=async name=>{
            const {data}=await send('Page.captureScreenshot',{format:'png'});
            await fs.writeFile(join(directory,name+'.png'),Buffer.from(data,'base64'));
        };
        await send('Emulation.setFocusEmulationEnabled',{enabled:true});
        const home='/uk/?country=UA';
        await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        for(const width of [320,390,768,1024,1440,1920]){
            await navigate(home,width);
            assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
            assert.equal(await evaluate('document.querySelectorAll("[data-slide] img").length'),1);
            const layout=await evaluate('(()=>{const el=document.querySelector("[data-home-slider]");return {height:el.offsetHeight,top:document.querySelector("#catalog-categories").offsetTop};})()');
            if(width===390||width===1440)await shot(width===390?'mobile':'desktop');
            await evaluate('document.querySelector("[data-slider-step=\\"1\\"]").click()');
            assert.equal(await evaluate(selected),1);
            const after=await evaluate('(()=>{const el=document.querySelector("[data-home-slider]");return {height:el.offsetHeight,top:document.querySelector("#catalog-categories").offsetTop};})()');
            assert.deepEqual(layout,after);
            if(width===390){
                const box=await evaluate('(()=>{const r=document.querySelector("[data-slider-track]").getBoundingClientRect();return {x:r.left+45,y:r.top+45};})()');
                await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+170,y:box.y}]});
                await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+85,y:box.y}]});
                await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
                await until(async()=>await evaluate(selected)===2);
            }
        }
        await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
        await navigate(home,1440);
        await shot('desktop');
        await until(async()=>await evaluate(selected)===1);
        await evaluate('document.querySelector("[data-home-slider]").focus()');
        assert.equal(await evaluate('document.activeElement.matches("[data-home-slider]")'),true);
        await delay(6200);
        assert.equal(await evaluate(selected),1);
        await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
        await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
        assert.equal(await evaluate(selected),0);
        assert.equal(await evaluate('document.querySelector("[data-slider-pause]").getAttribute("aria-label")===document.querySelector("[data-slider-pause]").dataset.play'),true);
        await evaluate('document.querySelector("[data-slider-pause]").click();document.activeElement.blur()');
        await until(async()=>await evaluate(selected)===1);

        const split=adminCookie.indexOf('=');
        await send('Network.setCookie',{name:adminCookie.slice(0,split),value:decodeURIComponent(adminCookie.slice(split+1)),url:origin});
        await navigate('/admin/system/home-slider',1440,true);
        await evaluate('document.querySelector(".report-workspace details").open=true');
        await shot('admin');
        const order=await evaluate('Array.from(document.querySelector("[data-slider-order]").children).map(row=>row.dataset.orderId)');
        await evaluate('document.querySelector("[data-slider-move=\\"1\\"]").click()');
        const replaced=await evaluate('Array.from(document.querySelector("[data-slider-order]").children).map(row=>row.dataset.orderId)');
        assert.equal(replaced[0],order[1]);
        assert.equal(await evaluate('document.querySelector("[data-slider-save-order]").disabled'),false);
        await evaluate(`(()=>{
            const list=document.querySelector('[data-slider-order]');
            const grip=list.lastElementChild.querySelector('[data-slider-grip]');
            const target=list.firstElementChild;
            const drag=new DataTransfer();
            grip.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:drag}));
            target.dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:drag,clientY:target.getBoundingClientRect().top}));
            grip.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:drag}));
        })()`);
        const dragged=await evaluate('Array.from(document.querySelector("[data-slider-order]").children).map(row=>row.dataset.orderId)');
        assert.equal(dragged[0],order.at(-1));
        console.log('Chrome slider: six widths, lazy images, stable layout, swipe, autoplay, focus and keyboard passed.');
    }finally{socket?.close();chrome.kill();}
};
