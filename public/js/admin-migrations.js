(() => {
    const progress=document.querySelector('[data-migration-progress]');
    const form=()=>document.querySelector('[data-migration-apply]');
    const phase=progress?.querySelector('[data-migration-phase]');
    const statusEndpoint='/admin/system/migrations/progress';
    const timestamp=new Intl.DateTimeFormat(document.documentElement.lang,{dateStyle:'short',timeStyle:'medium',timeZone:'UTC'});
    let timer,busy=false,jobId=progress?.dataset.job||'';
    let previousId=null, lookUntil=0;

    const lock=value=>{
        busy=value;
        const button=form()?.querySelector('button');
        if(button)button.disabled=value;
    };
    document.addEventListener('change',event=>{
        if(!event.target.matches('[data-migration-database]'))return;
        const database=event.target.value;
        clearTimeout(timer);
        const apply=event.target.form;
        apply.reset();
        if(apply.elements.plan)apply.elements.plan.value='';
        lock(true);
        window.location.assign(apply.action+'?'+new URLSearchParams({database}));
    });
    window.addEventListener('pageshow',event=>{if(event.persisted)window.location.reload();});
    if(!progress)return;

    function show(message) {
        progress.hidden=false;
        phase.textContent=message;
    }

    function render(job) {
        show(job.phase);
        progress.querySelector('[data-migration-bar]').value=job.progress;
        const backup=progress.querySelector('[data-migration-backup]');
        backup.hidden=!job.backupId;
        backup.querySelector('code').textContent=job.backupId||'';
        const list=progress.querySelector('[data-migration-log]');
        list.replaceChildren(...job.entries.map(entry=>{
            const item=document.createElement('li');
            const time=document.createElement('time');
            time.dateTime=entry.at;
            time.textContent=timestamp.format(new Date(entry.at));
            const detail=[entry.message,entry.file,entry.statement ? '#'+entry.statement : '',entry.code,entry.exitCode!=null ? progress.dataset.exit+' '+entry.exitCode : ''].filter(Boolean).join(' \u00b7 ');
            item.append(time,' ',detail);
            return item;
        }));
    }

    async function request(url,options={}) {
        return fetch(url,{...options,headers:{Accept:'application/json'},cache:'no-store',
            signal:AbortSignal.timeout?.(12000)});
    }

    async function refreshTable() {
        const query=new URLSearchParams({database:progress.dataset.database});
        const response=await fetch('/admin/system/migrations?'+query,{cache:'no-store',signal:AbortSignal.timeout?.(12000)});
        if(!response.ok)throw new Error('STATUS');
        const page=new DOMParser().parseFromString(await response.text(),'text/html');
        const summary=page.querySelector('[data-migration-summary]');
        if(!summary)throw new Error('STATUS');
        document.querySelector('[data-migration-summary]').replaceWith(summary);
    }

    async function poll() {
        clearTimeout(timer);
        try{
            const params=new URLSearchParams({database:progress.dataset.database});
            if(jobId)params.set('id',jobId);
            const response=await request(statusEndpoint+'?'+params);
            if(response.redirected||response.status===403){
                show(progress.dataset.failed);
                return;
            }
            if(!response.ok)throw new Error('STATUS');
            const {job}=await response.json();
            if(!job||job.id===previousId&&!job.active){
                if(Date.now()<lookUntil){timer=setTimeout(poll,1400);return;}
                show(progress.dataset.failed);
                lock(false);
                return;
            }
            jobId=job.id;
            previousId=null;
            lookUntil=0;
            render(job);
            if(!job.active){
                await refreshTable();
                lock(false);
                return;
            }
        }catch{
            show(progress.dataset.offline);
        }
        timer=setTimeout(poll,1800);
    }

    document.addEventListener('submit',async event=>{
        if(!event.target.matches('[data-migration-apply]'))return;
        event.preventDefault();
        const apply=event.target;
        if(busy||!apply.elements.plan?.value)return;
        const body=new URLSearchParams(new FormData(apply));
        lock(true);
        show(progress.dataset.starting);
        const oldId=jobId;
        try{
            const response=await request(apply.action,{method:'POST',body});
            const result=await response.json().catch(()=>null);
            if(!response.ok){
                show(result?.error||progress.dataset.failed);
                if(response.status===409){jobId='';previousId=oldId;void poll();}
                else lock(false);
                return;
            }
            if(!result?.id)throw new Error('STATUS');
            apply.reset();
            jobId=result.id;
            history.replaceState(null,'','/admin/system/migrations?'+new URLSearchParams({database:result.database,job:jobId}));
            void poll();
        }catch{
            // A disconnected POST may already have scheduled a durable job.
            jobId='';
            previousId=oldId;
            lookUntil=Date.now()+12000;
            show(progress.dataset.offline);
            void poll();
        }
    });
    if(progress.dataset.active==='1'){
        lock(true);
        void poll();
    }
})();
