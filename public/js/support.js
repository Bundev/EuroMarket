(() => {
    const thread = document.querySelector('[data-support-thread]');
    const token = document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    const labels = thread ? JSON.parse(thread.dataset.labels) : null;
    let cursor = thread ? Math.max(0,...[...thread.querySelectorAll('[data-entry]')].map(el=>Number(el.dataset.entry))) : 0;
    let polling = null;
    let readCursor = 0;
    const customerThread = thread?.closest('.support-customer-thread');
    const staffThread = thread?.closest('.support-admin-thread');
    const styledThread = customerThread || staffThread;
    const refreshError = customerThread?.querySelector('[data-support-refresh-error]');
    const locale = document.documentElement.lang;
    const dateLabel = new Intl.DateTimeFormat(locale,{dateStyle:'long',timeZone:'UTC'});
    const timeLabel = new Intl.DateTimeFormat(locale,{timeStyle:'short',timeZone:'UTC'});
    const relative = new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
    function groupDates() {
        if(!styledThread) return;
        thread.querySelectorAll('.support-day').forEach(node=>node.remove());
        let previous;
        for(const entry of thread.querySelectorAll('[data-entry]')){
            const instant=new Date(entry.dataset.date);
            const day=Math.floor(instant/86400000);
            if(day===previous) continue;
            previous=day;
            const offset=day-Math.floor(Date.now()/86400000);
            const divider=document.createElement('div');
            divider.className='support-day';
            divider.textContent=offset===0||offset===-1?relative.format(offset,'day'):dateLabel.format(instant);
            entry.before(divider);
        }
    }
    async function markRead() {
        if (!thread || document.hidden || !token || cursor<=readCursor) return;
        const through=cursor;
        const response=await fetch(thread.dataset.url+'/read',{method:'POST',headers:{'X-CSRF-Token':token},body:new URLSearchParams({through})});
        if(response.ok)readCursor=Math.max(readCursor,through);
    }
    function refresh() {
        if (!thread || document.hidden) return;
        if (!polling) polling = loadUpdates().finally(() => { polling = null; });
        return polling;
    }
    async function loadUpdates() {
        try {
            const response=await fetch(thread.dataset.url+'/updates?after='+cursor,{headers:{Accept:'application/json'},cache:'no-store'});
            if (!response.ok) throw new Error();
            const {messages,status}=await response.json();
            const stick=thread.scrollHeight-thread.scrollTop-thread.clientHeight<64;
            const previous=cursor;
            for (const item of messages) {
                if (item.id<=cursor) continue;
                if(customerThread && item.internal) continue;
                const article=document.createElement('article');
                article.dataset.entry=item.id;
                article.dataset.date=new Date(item.created_at).toISOString();
                article.className='card card-body support-message'+(item.from_staff?'':' support-message-owner')+(item.internal?' support-note':'');
                const name=document.createElement('strong');
                const author=item.author_name||(item.from_staff?labels.staff:labels.owner);
                name.className='support-entry-author';
                if(staffThread){
                    const icon=document.createElement('span');icon.className='support-entry-avatar';icon.setAttribute('aria-hidden','true');
                    icon.textContent=item.internal?'🔒':Array.from(author).slice(0,2).join('').toLocaleUpperCase(locale);
                    name.append(icon);
                }
                name.append(item.internal?labels.note+' · '+author:author);
                const text=document.createElement('p'); text.className='mb-1 support-body';text.textContent=item.body;
                const time=document.createElement(customerThread?'time':'small');
                if(customerThread){
                    time.className='support-entry-time';
                    time.dateTime=article.dataset.date;
                    time.textContent=timeLabel.format(new Date(item.created_at));
                } else time.textContent=new Date(item.created_at).toLocaleString(locale);
                article.append(name,text,time);
                for(const id of item.attachments || []){
                    const link=document.createElement('a');link.className='support-file';
                    link.href=thread.dataset.url+'/files/'+id;
                    if(staffThread){ const picture=document.createElement('img');picture.src=link.href+'?preview=1';picture.alt='';picture.loading='lazy';link.append(picture); }
                    link.append(labels.file+' #'+id);article.append(link);
                }
                thread.append(article);cursor=item.id;
            }
            for(const badge of document.querySelectorAll('[data-support-status]')){
                badge.textContent=labels.statuses[status]||badge.textContent;
                if(styledThread) badge.dataset.status=status;
            }
            if(previous!==cursor){ groupDates(); if(styledThread&&stick)thread.scrollTop=thread.scrollHeight; }
            if(refreshError) refreshError.hidden=true;
            await markRead();
        } catch { if(refreshError) refreshError.hidden=false; }
    }
    if(thread){
        groupDates();
        if(styledThread) thread.scrollTop=thread.scrollHeight;
        markRead().catch(()=>{});
        const timer=setInterval(refresh,7000);
        window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
    }
    document.querySelector('[data-support-filters]')?.addEventListener('change',event=>{
        if(event.target.matches('select')) event.currentTarget.requestSubmit();
    });
    for (const form of document.querySelectorAll('[data-support-upload]')) {
        const files=form.querySelector('input[type=file]');
        if(files){
            const preview=document.createElement('div');
            preview.className='support-upload-preview';
            files.closest('label').after(preview);
            let urls=[];
            const clear=()=>{urls.forEach(url=>URL.revokeObjectURL(url));urls=[];preview.replaceChildren();};
            files.addEventListener('change',()=>{
                clear();
                for(const file of Array.from(files.files).slice(0,5)){
                    if(!/\.(?:jpe?g|png|webp)$/i.test(file.name)||file.size>2*1024*1024)continue;
                    const image=document.createElement('img');
                    const url=URL.createObjectURL(file);
                    urls.push(url);image.src=url;image.alt=file.name;preview.append(image);
                }
            });
            form.addEventListener('reset',clear);
            window.addEventListener('pagehide',clear,{once:true});
        }
        form.addEventListener('submit',async event=>{
            event.preventDefault();
            const button=form.querySelector('button[type=submit],button:not([type])');
            if(button.disabled)return;
            const error=form.querySelector('[data-support-error]');
            button.disabled=true;error.hidden=true;
            try{
                // The hidden action field shadows HTMLFormElement.action.
                const response=await fetch(form.getAttribute('action'),{method:'POST',headers:{Accept:'application/json','X-CSRF-Token':token},body:new FormData(form)});
                const data=await response.json();
                if(!response.ok)throw new Error(data.error);
                if(!thread) return location.assign(data.redirect);
                form.reset();
                form.elements.request_key.value=data.requestKey;
                if(polling) await polling;
                await refresh();
            }catch(failure){
                error.textContent=failure instanceof SyntaxError ? form.dataset.error : failure.message || form.dataset.error;
                error.hidden=false;
            }finally{button.disabled=false;}
        });
    }
})();
