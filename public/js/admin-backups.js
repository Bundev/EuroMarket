(() => {
    const start = document.querySelector('[data-backup-start]');
    const progress = document.querySelector('[data-backup-progress]');
    const dialog = document.querySelector('[data-backup-dialog]');
    if (!start || !progress || !dialog) return;

    let busy = false;
    const setBusy = value => {
        busy = value;
        document.querySelectorAll('[data-backup-launch] button[type="submit"]').forEach(button => { button.disabled = value; });
    };
    const passwordForm = dialog.querySelector('form');
    const confirm = dialog.querySelector('[data-backup-confirm]');
    const request = (url, options = {}) => fetch(url, {
        ...options, headers: { Accept: 'application/json' }, cache: 'no-store'
    });
    const show = message => {
        progress.textContent = message;
        progress.hidden = false;
    };

    function positionActions(menu) {
        const trigger = menu.previousElementSibling.getBoundingClientRect();
        const { clientWidth, clientHeight } = document.documentElement;
        const gap = 8;
        const width = menu.offsetWidth, height = menu.offsetHeight;
        const below = trigger.bottom + gap;
        const top = below + height <= clientHeight - gap ? below : trigger.top - height - gap;
        menu.style.left = Math.max(gap, Math.min(trigger.right - width, clientWidth - width - gap)) + 'px';
        menu.style.top = Math.max(gap, Math.min(top, clientHeight - height - gap)) + 'px';
    }
    document.addEventListener('toggle', event => {
        if (event.newState === 'open' && event.target.matches('.backup-actions-menu')) positionActions(event.target);
    }, true);
    function trackActions(event) {
        const menu = document.querySelector('.backup-actions-menu:popover-open');
        if (!menu || (event.target instanceof Node && menu.contains(event.target))) return;
        const trigger = menu.previousElementSibling.getBoundingClientRect();
        const clip = menu.closest('.report-table-wrap').getBoundingClientRect();
        const viewport = document.documentElement;
        if (trigger.bottom <= 0 || trigger.top >= viewport.clientHeight ||
            trigger.right <= Math.max(0, clip.left) || trigger.left >= Math.min(viewport.clientWidth, clip.right)) {
            menu.hidePopover();
        } else {
            positionActions(menu);
        }
    }
    window.addEventListener('scroll', trackActions, { capture: true, passive: true });
    window.addEventListener('resize', trackActions);
    document.addEventListener('click', event => {
        event.target.closest('.backup-actions-menu button:not(:disabled)')?.closest('.backup-actions-menu').hidePopover();
    });

    document.addEventListener('click', event => {
        const button = event.target.closest('[data-backup-operation]');
        if (!button) return;
        passwordForm.reset();
        passwordForm.action = button.dataset.backupOperation;
        dialog.querySelector('h2').textContent = button.textContent;
        dialog.querySelector('[data-backup-submit]').textContent = button.textContent;
        confirm.textContent = button.dataset.confirm || '';
        confirm.hidden = !confirm.textContent;
        dialog.showModal();
    });
    dialog.querySelector('[data-backup-cancel]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => passwordForm.reset());

    async function refreshHistory() {
        const response = await fetch(location.href, { cache: 'no-store' });
        if (!response.ok) return;
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        for (const selector of ['[data-backup-history]', '[data-backup-summary]']) {
            const updated = page.querySelector(selector);
            if (updated) document.querySelector(selector)?.replaceWith(updated);
        }
    }

    async function pollCloud() {
        const rows=[...document.querySelectorAll('[data-drive-progress]')];
        let completed=false;
        await Promise.all(rows.map(async row=>{
            try{
                const response=await request('/admin/backups/drive/'+encodeURIComponent(row.dataset.driveProgress)+'/status');
                if(!response.ok)return;
                const state=await response.json();
                row.querySelector('[data-drive-message]').textContent=state.message;
                row.querySelector('progress').value=state.percent;
                if(!['queued','uploading'].includes(state.status))completed=true;
            }catch{}
        }));
        if(completed && !document.querySelector('.backup-actions-menu:popover-open') && !dialog.open)await refreshHistory().catch(()=>{});
        setTimeout(pollCloud,4000);
    }
    if(document.querySelector('#drive-settings'))setTimeout(pollCloud,2500);

    const folders=document.querySelector('[data-drive-folders]');
    folders?.addEventListener('click',async()=>{
        const error=folders.form.querySelector('[data-drive-folder-error]');
        folders.disabled=true;
        error.hidden=true;
        try{
            const response=await request('/admin/backups/drive/folders');
            if(!response.ok)throw new Error((await response.json().catch(()=>null))?.error || folders.dataset.error);
            const items=await response.json();
            document.querySelector('#backup-drive-folders').replaceChildren(...items.map(item=>new Option(item.name,item.id)));
            folders.form.elements.folderId.focus();
        }catch(cause){
            error.textContent=cause.message || folders.dataset.error;
            error.hidden=false;
        }finally{folders.disabled=false;}
    });

    async function poll(id) {
        try {
            const response = await request('/admin/backups/' + encodeURIComponent(id) + '/status');
            if ([403, 404].includes(response.status)) {
                setBusy(false);
                show(progress.dataset.error);
                return;
            }
            if (!response.ok) throw new Error();
            const item = await response.json();
            show(item.message);
            if (item.status !== 'running') {
                setBusy(false);
                await refreshHistory().catch(()=>{});
                return;
            }
        } catch {
            show(progress.dataset.error);
            if (!busy) return;
        }
        setTimeout(() => poll(id), 2500);
    }

    document.addEventListener('submit', async event => {
        const form = event.target;
        if (!form.matches('[data-backup-launch]')) return;
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        show(progress.dataset.running);
        try {
            const response = await request(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
            const result = await response.json();
            if (!response.ok) {
                show(result.error || progress.dataset.error);
                setBusy(false);
                return;
            }
            void poll(result.id);
        } catch {
            show(progress.dataset.error);
            setBusy(false);
        }
    });
    if (progress.dataset.active) {
        setBusy(true);
        void poll(progress.dataset.active);
    }

    const upload = document.querySelector('[data-recovery-upload]');
    const recovery = document.querySelector('[data-recovery-confirm]');
    const uploadForm = upload.querySelector('form');
    const recoveryForm = recovery.querySelector('form');
    const uploadStatus = upload.querySelector('[data-recovery-upload-status]');
    document.querySelector('[data-recovery-upload-open]').addEventListener('click',()=>upload.showModal());
    document.addEventListener('click',event=>{
        const button = event.target.closest('[data-recovery-id]');
        if (!button) return;
        recoveryForm.reset();
        recoveryForm.action = '/admin/backups/recovery/' + encodeURIComponent(button.dataset.recoveryId);
        recoveryForm.elements.kind.value = button.dataset.recoveryKind;
        recoveryForm.querySelector('[data-recovery-name]').textContent = button.dataset.recoveryName;
        recovery.showModal();
    });
    for (const popup of [upload,recovery]) {
        popup.querySelector('[data-recovery-close]').addEventListener('click',()=>popup.close());
    }
    recovery.addEventListener('close',()=>recoveryForm.reset());
    for(const label of document.querySelectorAll('[data-recovery-progress]')){
        const update = async ()=>{
            try {
                const response = await request('/admin/backups/recovery/'+encodeURIComponent(label.dataset.recoveryProgress)+'/status');
                if([403,404].includes(response.status))return;
                if(response.ok){
                    const status = await response.json();
                    label.textContent = status.message;
                    if(!status.pending)return;
                }
            }catch{}
            setTimeout(update,3000);
        };
        void update();
    }
    uploadForm.addEventListener('submit',async event=>{
        event.preventDefault();
        const submit = uploadForm.querySelector('button:not([type=button])');
        if (submit.disabled) return;
        const file = uploadForm.elements.archive.files[0];
        if (!file) return;
        submit.disabled = true;
        uploadStatus.textContent = uploadStatus.dataset.running;
        try {
            const url = new URL(uploadForm.action);
            url.searchParams.set('name',file.name);
            const result = await fetch(url,{method:'POST',body:file,headers:{
                Accept:'application/json','Content-Type':'application/octet-stream','X-CSRF-Token':uploadForm.elements._csrf.value
            }});
            if (result.ok) return location.reload();
            uploadStatus.textContent = (await result.json()).error || uploadStatus.dataset.error;
        } catch {
            uploadStatus.textContent = uploadStatus.dataset.error;
        } finally {
            submit.disabled = false;
        }
    });
})();
