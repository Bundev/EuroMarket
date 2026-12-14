(() => {
    const get = name => new RegExp('(?:^|;\\s*)'+name+'=([^;]+)').exec(document.cookie)?.[1];
    const cookie = (name,value,days) => {
        document.cookie=name+'='+value+'; Path=/; Max-Age='+(days*86400)+'; SameSite=Lax'+
            (location.protocol==='https:'?'; Secure':'');
    };
    const optedIn = () => get('em_analytics_consent')==='v2' && Boolean(get('em_analytics_id'));
    const token = document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    const headers = {'X-CSRF-Token':token,'Content-Type':'application/json'};
    const trigger=document.querySelector('[data-open-privacy-settings]');
    const dialog=document.querySelector('[data-privacy-dialog]');
    if(trigger && dialog?.showModal){
        trigger.addEventListener('click',event=>{
            if(event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
            event.preventDefault();
            dialog.showModal();
        });
        dialog.addEventListener('close',()=>trigger.focus());
    }
    for(const controls of document.querySelectorAll('[data-analytics-controls]')){
        const enable=controls.querySelector('[data-analytics-enable]');
        const disable=controls.querySelector('[data-analytics-disable]');
        enable.hidden=optedIn();
        disable.hidden=!optedIn();
        enable.addEventListener('click',()=>{
            const id=[...crypto.getRandomValues(new Uint8Array(16))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
            cookie('em_analytics_id',id,180);
            cookie('em_analytics_consent','v2',180);
            location.reload();
        });
        disable.addEventListener('click',async()=>{
            disable.disabled=true;
            try {
                if(token)await fetch('/api/registration-attribution',{method:'POST',headers,
                    body:JSON.stringify({withdraw:true}),signal:AbortSignal.timeout(1500)});
            } catch { /* Local withdrawal applies even if the server is unavailable. */ }
            cookie('avizo_ga4_consent','',-1);
            cookie('em_analytics_id','',-1);
            cookie('em_analytics_consent','',-1);
            location.reload();
        });
    }
    const gaControls=[...document.querySelectorAll('[data-ga4-controls]')];
    for(const controls of gaControls){
        controls.hidden=!optedIn();
        const checkbox=controls.querySelector('[data-ga4-consent]');
        checkbox.checked=/^v1\.[a-f0-9]{32}$/.test(get('avizo_ga4_consent')||'');
        checkbox.addEventListener('change',()=>{
            const allowed=checkbox.checked&&optedIn();
            const value=allowed?'v1.'+[...crypto.getRandomValues(new Uint8Array(16))]
                .map(byte=>byte.toString(16).padStart(2,'0')).join(''):'';
            cookie('avizo_ga4_consent',value,allowed?180:-1);
            for(const control of gaControls)control.querySelector('[data-ga4-consent]').checked=allowed;
        });
    }
    if(!token||!optedIn())return;
    const stepTimes=new Map();
    window.EuroMarketSellerStep=step=>{
        if(!optedIn())return;
        const now=Date.now();
        if(now-(stepTimes.get(step)||0)<30000)return;
        stepTimes.set(step,now);
        fetch('/api/seller-conversion',{method:'POST',headers,keepalive:true,body:JSON.stringify({step})}).catch(()=>{});
    };
    document.addEventListener('click',event=>{
        if(event.target.closest('a[href="/listings/create"]'))window.EuroMarketSellerStep('click');
    });
    const ping=()=>{
        if(document.visibilityState==='visible'&&optedIn())fetch('/api/site-presence',{
            method:'POST',headers,body:'{}',keepalive:true
        }).catch(()=>{});
    };
    setInterval(ping,60000);
    document.addEventListener('visibilitychange',ping);
})();
