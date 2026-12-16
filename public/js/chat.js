(() => {
    const page = document.querySelector('[data-chat-workspace]');
    if (!page) return;
    const endpoint = page.dataset.chatId ? '/api/messages/' + page.dataset.chatId : null;
    const sidebar = page.querySelector('[data-chat-sidebar]');
    const inboxStatus = page.querySelector('[data-chat-inbox-status]');
    const history = page.querySelector('.chat-history');
    const list = page.querySelector('.chat-message-list');
    const older = page.querySelector('[data-chat-older]');
    const jump = page.querySelector('[data-chat-new]');
    const empty = page.querySelector('[data-chat-empty]');
    const status = page.querySelector('[data-chat-status]');
    const restricted = page.querySelector('[data-chat-restricted]');
    const sendError = page.querySelector('[data-chat-send-error]');
    const form = page.querySelector('.chat-compose');
    const token = document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    const labels = JSON.parse(page.dataset.labels);
    const query = new URLSearchParams();
    const incoming = new URLSearchParams(location.search);
    for (const key of ['page','q','filter']) if (incoming.has(key)) query.set(key,incoming.get(key));
    const language = document.documentElement.lang;
    const short = new Intl.DateTimeFormat(language,{timeZone:'UTC',hour:'numeric',minute:'2-digit'});
    const full = new Intl.DateTimeFormat(language,{timeZone:'UTC',dateStyle:'medium',timeStyle:'short'});
    const dayLabel = new Intl.DateTimeFormat(language,{timeZone:'UTC',dateStyle:'long'});
    const relative = new Intl.RelativeTimeFormat(language,{numeric:'auto'});
    const seen = new Map([...list?.querySelectorAll('[data-message-id]') || []].map(row=>[Number(row.dataset.messageId),row]));
    let cursor = Math.max(0,...seen.keys());
    let lastRead = 0;
    let reading = false;
    let polling;
    let timer;
    let expired = false;
    let active = true;
    let pending = null;
    let sidebarMarkup;

    function fitWorkspace() {
        page.style.setProperty('--chat-top',Math.ceil(page.getBoundingClientRect().top+window.scrollY)+'px');
    }
    const siteHeader = document.querySelector('.site-header');
    const reminder = document.querySelector('[data-email-reminder-banner]');
    if (window.ResizeObserver) {
        const observer = new ResizeObserver(fitWorkspace);
        if (siteHeader) observer.observe(siteHeader);
        if (reminder) observer.observe(reminder);
    }
    window.addEventListener('resize',fitWorkspace);
    window.visualViewport?.addEventListener('resize',fitWorkspace);
    fitWorkspace();

    async function api(url,body,signal) {
        const response = await fetch(url,{method:body===undefined?'GET':'POST',cache:'no-store',signal,
            headers:{'Content-Type':'application/json','X-CSRF-Token':token},
            ...(body===undefined?{}:{body:JSON.stringify(body)})});
        const result = await response.json().catch(()=>({}));
        if (response.status===401 || (response.status===403 && result.code!=='EMAIL_VERIFICATION_REQUIRED')) expired = true;
        const account = document.querySelector('[data-notification-account]')?.dataset.notificationAccount;
        if (result.accountId && result.accountId !== account) {
            expired = true;
            throw new Error(labels.error);
        }
        if (!response.ok) throw new Error(result.error || labels.error);
        return result;
    }

    function receipt(node,read) {
        const label = read ? labels.read : labels.sent;
        node.textContent = read ? '✓✓' : '✓';
        node.title = label;
        node.setAttribute('aria-label',label);
        node.classList.toggle('is-read',read);
    }

    function safeLink(part) {
        const host=document.createElement('bdi');
        host.textContent=part.host;
        if(part.denied){
            const label=document.createElement('span');
            label.className='chat-link-blocked';
            label.append(host,' '+labels.disabledLink);
            return label;
        }
        let url;
        try{url=new URL(part.href);}catch{return host;}
        if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hostname!==part.host)return host;
        const link=document.createElement('a');
        link.href=url.href;
        link.rel='noopener noreferrer nofollow ugc';
        link.target='_blank';
        if(!part.caution){link.append(host);return link;}
        const details=document.createElement('details');
        const summary=document.createElement('summary');
        summary.append(host);
        details.className='chat-link-caution';
        link.append(labels.external+' ',host.cloneNode(true));
        details.append(summary,labels.riskLink+' ',link);
        return details;
    }

    function reportLink(id,text,href='/messages/'+page.dataset.chatId+'/report/'+id){
        const link=document.createElement('a');
        link.href=href;
        link.textContent=text;
        return link;
    }

    function render(message) {
        const id = Number(message.id);
        if (seen.has(id)) return false;
        const row = document.createElement('article');
        row.className = 'chat-message' + (message.mine?' chat-message-mine':'');
        row.dataset.messageId = id;
        row.dataset.mine = String(message.mine);
        const instant = new Date(message.createdAt);
        row.dataset.day = instant.toISOString().slice(0,10);
        const text = document.createElement(message.parts?'div':'p');
        if(message.parts){
            text.className='chat-message-text';
            for(const part of message.parts)text.append(part.text===undefined?safeLink(part):part.text);
        }else text.textContent = message.body;
        const meta = document.createElement('small');
        const time = document.createElement('time');
        time.dateTime = instant.toISOString();
        time.textContent = short.format(instant);
        time.title = full.format(instant)+' UTC';
        time.setAttribute('aria-label',time.title);
        meta.append(time);
        if (message.mine) {
            const icon = document.createElement('span');
            icon.dataset.receipt = '';
            receipt(icon,Boolean(message.readAt));
            meta.append(icon);
        }
        row.append(text);
        if(message.parts&&!message.mine){
            const report=reportLink(id,labels.report);
            const warning=Object.hasOwn(labels.warnings,message.warning)?labels.warnings[message.warning]:null;
            if(warning&&![...list.querySelectorAll('[data-chat-warning]')].some(node=>!node.hidden&&node.dataset.chatWarning===message.warning)){
                const panel=document.createElement('aside');
                const title=document.createElement('strong');
                title.textContent=warning;
                panel.className='chat-security-warning';
                panel.dataset.chatWarning=message.warning;
                panel.append(title,reportLink(id,labels.help,'/messages/safety'),report,reportLink(id,labels.block,'#chat-block-control'));
                row.append(panel);
            }else{
                report.className='chat-message-report';
                meta.append(report);
            }
        }
        row.append(meta);
        const next = [...list.children].find(item=>Number(item.dataset.messageId)>id);
        list.insertBefore(row,next||null);
        seen.set(id,row);
        empty.hidden = true;
        return true;
    }

    function groupDays() {
        list.querySelectorAll('[data-chat-day]').forEach(node=>node.remove());
        let previous;
        for (const row of [...list.children]) {
            const day = row.dataset.day;
            if (day===previous) continue;
            previous = day;
            const date = new Date(day+'T00:00:00Z');
            const offset = Math.floor(date/86400000)-Math.floor(Date.now()/86400000);
            const title = document.createElement('div');
            title.className = 'chat-day';
            title.dataset.chatDay = '';
            title.textContent = offset===0||offset===-1?relative.format(offset,'day'):dayLabel.format(date);
            list.insertBefore(title,row);
        }
    }

    page.addEventListener('click',event=>{
        if(!event.target.closest('a[href="#chat-block-control"]'))return;
        const control=page.querySelector('#chat-block-control');
        if(control){control.closest('details').open=true;control.querySelector('button')?.focus();}
    });

    const nearBottom = () => history.scrollHeight-history.clientHeight-history.scrollTop<80;
    function bottom() { history.scrollTop=history.scrollHeight; jump.hidden=true; }

    function updateSidebar(data,requestedAt) {
        if (typeof data.html === 'string' && !sidebar.contains(document.activeElement) && sidebarMarkup !== data.html) {
            const top = sidebar.scrollTop;
            // The same-origin EJS fragment escapes names, titles and message previews.
            const template = document.createElement('template');
            template.innerHTML = data.html;
            sidebar.replaceChildren(template.content);
            sidebar.scrollTop = top;
            sidebarMarkup = data.html;
        }
        if (Number.isFinite(data.unread)) document.dispatchEvent(new CustomEvent('messages:unread',{detail:data.unread}));
        if (data.latestNotification !== undefined) document.dispatchEvent(new CustomEvent('notifications:poll',{detail:{...data,requestedAt}}));
    }

    async function markRead() {
        if (!endpoint || reading || expired || document.hidden || !nearBottom() || cursor<=lastRead) return;
        const upTo = cursor;
        reading = true;
        try {
            const result = await api(endpoint+'/read',{up_to:upTo});
            lastRead = upTo;
            document.dispatchEvent(new CustomEvent('messages:unread',{detail:result.unread}));
            const row = sidebar.querySelector('[aria-current="page"]');
            if (row && cursor===upTo) {
                row.classList.remove('chat-dialog-unread');
                row.querySelector('.badge')?.remove();
                if (query.get('filter')==='unread' && !row.contains(document.activeElement) && row!==document.activeElement) row.remove();
            }
        } finally { reading=false; }
    }

    function schedule(delay) {
        clearTimeout(timer);
        if(active&&!document.hidden&&!expired) timer=setTimeout(refresh,delay);
    }

    async function refresh() {
        if(!active||document.hidden||expired||polling) return;
        clearTimeout(timer);
        const request = new AbortController();
        const requestedAt = performance.timeOrigin + performance.now();
        polling = request;
        let newer = false;
        let hadMore = false;
        const stick = history ? nearBottom() : false;
        try {
            const params = new URLSearchParams(query);
            if (reminder?.isConnected) params.set('email_reminder','1');
            if(endpoint) {
                params.set('inbox','1');
                params.set('after',String(cursor));
                const result = await api(endpoint+'?'+params,undefined,request.signal);
                for (const message of result.messages) {
                    newer = render(message)||newer;
                    cursor = Math.max(cursor,Number(message.id));
                }
                for (const [id,row] of seen) {
                    if(id<=result.readThrough && row.dataset.mine==='true') receipt(row.querySelector('[data-receipt]'),true);
                }
                if(newer) groupDays();
                if(stick) bottom();
                else if(newer) jump.hidden=false;
                if (form) { form.hidden = !result.canSend; restricted.hidden = result.canSend; }
                hadMore = result.hasMore;
                updateSidebar(result,requestedAt);
                if (!hadMore) await markRead();
            } else updateSidebar(await api('/api/messages/inbox?'+params,undefined,request.signal),requestedAt);
            (status||inboxStatus).textContent='';
        } catch(error) {
            if(error.name!=='AbortError') (status||inboxStatus).textContent=error instanceof TypeError?labels.offline:error.message;
        } finally {
            if(polling===request) polling=null;
            schedule(hadMore?100:5000);
        }
    }

    if(history) {
        bottom();
        history.addEventListener('scroll',()=>{
            if (!nearBottom()) return;
            jump.hidden=true;
            void markRead().catch(error=>{if(status) status.textContent=error.message;});
        },{passive:true});
        older.addEventListener('click',async()=>{
            if(older.disabled||!seen.size) return;
            older.disabled=true;
            try {
                const result=await api(endpoint+'?before='+Math.min(...seen.keys()));
                const height=history.scrollHeight, top=history.scrollTop;
                for(const message of result.messages) render(message);
                groupDays();
                older.hidden=!result.hasMore;
                history.scrollTop=top+history.scrollHeight-height;
            } catch(error) { status.textContent=error.message; }
            finally { older.disabled=false; }
        });
        jump.addEventListener('click',bottom);
        const menu=page.querySelector('.chat-more');
        if(menu) {
            document.addEventListener('click',event=>{if(menu.open&&!menu.contains(event.target)) menu.open=false;});
            menu.addEventListener('keydown',event=>{if(event.key==='Escape'){menu.open=false;menu.querySelector('summary').focus();}});
        }
    }

    if(form) {
        const field=form.querySelector('textarea');
        const button=form.querySelector('button');
        const buttonLabel=button.querySelector('[data-chat-send-label]');
        function resize() {
            const stick=nearBottom();
            field.style.height='auto';
            field.style.height=Math.min(120,field.scrollHeight+2)+'px';
            if(stick) bottom();
        }
        field.addEventListener('input',resize);
        field.addEventListener('keydown',event=>{
            if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229) {
                event.preventDefault();
                if(!button.disabled) form.requestSubmit();
            }
        });
        form.addEventListener('submit',async event=>{
            event.preventDefault();
            const body=field.value.trim();
            if(!body||button.disabled||expired) return;
            if(!pending||pending.body!==body) pending={body,client_key:crypto.randomUUID()};
            button.disabled=true;
            field.readOnly=true;
            buttonLabel.textContent=labels.sending;
            button.setAttribute('aria-label',labels.sending);
            sendError.hidden=true;
            try {
                const result=await api(endpoint,pending);
                if(render(result.message)) groupDays();
                field.value='';
                pending=null;
                resize();
                bottom();
                window.EuroMarketToast?.showKey('messageSent','success',{key:'message-sent:'+result.message.id});
                if(!polling) void refresh();
            } catch(error) {
                sendError.textContent='⚠ '+(error instanceof TypeError?labels.retry:error.message||labels.retry);
                sendError.hidden=false;
            } finally {
                button.disabled=expired;
                field.readOnly=expired;
                buttonLabel.textContent=labels.send;
                button.setAttribute('aria-label',labels.send);
            }
        });
    }

    function pause() { clearTimeout(timer); polling?.abort(); }
    document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();else if(!polling)void refresh();});
    window.addEventListener('pagehide',()=>{active=false;pause();});
    window.addEventListener('pageshow',event=>{if(event.persisted){active=true;schedule(0);}});
    void refresh();
})();
