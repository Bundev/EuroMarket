(() => {
    const dropdown = document.querySelector('.header-notifications');
    const panel = dropdown?.querySelector('[data-notification-panel]');
    const latest = panel?.querySelector('[data-notification-latest]');
    const token = document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    if (!dropdown || !token) return;
    const account = dropdown.dataset.notificationAccount;
    const channelName = 'euromarket:notification-count:' + account;
    const now = () => performance.timeOrigin + performance.now();
    const numbers = new Intl.NumberFormat(document.documentElement.lang);
    let channel;
    if (account) {
        try { channel = new BroadcastChannel(channelName); } catch {}
    }
    let filter = '';
    let revision = 0;
    let pending;
    let renderedHtml;
    let mutating = false;
    let currentCount = Number(dropdown.dataset.notificationUnread);
    let cursor = dropdown.dataset.notificationCursor;
    let latestAt = 0;
    let queued;

    function counter(count) {
        if (!Number.isSafeInteger(count) || count < 0) return;
        const number = numbers.format(count);
        document.querySelectorAll('[data-notification-count]').forEach(badge => {
            badge.textContent = count > 99 ? '99+' : number;
            badge.hidden = count === 0;
        });
        document.querySelectorAll('[data-notification-total]').forEach(item => {
            item.textContent = item.dataset.label.replace('{count}',number);
        });
        document.querySelectorAll('[data-notification-read-all]').forEach(button => { button.disabled = count === 0 || mutating; });
    }
    function apply(update, {share = false, refresh = true} = {}) {
        if (update?.accountId !== account || !Number.isSafeInteger(update.unread) || update.unread < 0 ||
            !Number.isFinite(update.at) || update.at < latestAt) return;
        if (mutating) {
            if (!queued || update.at >= queued.at) queued = update;
            return;
        }
        latestAt = update.at;
        const changed = update.unread !== currentCount ||
            (typeof update.cursor === 'string' && update.cursor !== cursor);
        currentCount = update.unread;
        if (typeof update.cursor === 'string') cursor = update.cursor;
        counter(currentCount);
        if (update.read) markRows(update.read.id ?? null, update.read.through);
        if (!changed && !update.read) return;
        if (share) {
            if (channel) channel.postMessage(update);
            else {
                try { localStorage.setItem(channelName,JSON.stringify(update)); } catch {}
            }
        }
        if (refresh && dropdown.open) void load();
    }
    if (channel) channel.addEventListener('message',event => apply(event.data));
    else if (account) window.addEventListener('storage',event => {
        if (event.key !== channelName || !event.newValue) return;
        try { apply(JSON.parse(event.newValue)); } catch {}
    });
    function error(message) {
        document.querySelectorAll('[data-notification-error]').forEach(item => { item.textContent = message; });
    }
    async function api(url, body, signal) {
        const response = await fetch(url,{
            method: body === undefined ? 'GET' : 'POST', cache:'no-store', signal,
            headers:{'Content-Type':'application/json','X-CSRF-Token':token},
            ...(body === undefined ? {} : {body:JSON.stringify(body)})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.accountId !== account) throw new Error(data.error || panel.dataset.errorLabel);
        return data;
    }
    async function load() {
        if (!latest || !dropdown.open || mutating) return;
        pending?.abort();
        const request = new AbortController();
        pending = request;
        const version = revision;
        const at = now();
        latest.setAttribute('aria-busy','true');
        try {
            const data = await api('/api/notifications?panel=1&state='+filter,undefined,request.signal);
            if (version !== revision || request.signal.aborted) return;
            apply({accountId:account,unread:data.unread,at},{share:true,refresh:false});
            error('');
            if (renderedHtml === data.html) return;
            const active = document.activeElement;
            const focused = latest.contains(active) ? active.closest('[data-notification-id]') : null;
            const id = focused?.dataset.notificationId;
            const reading = focused && active.matches('[data-notification-read]');
            const scroll = latest.scrollTop;
            // The same-origin EJS partial escapes all record fields.
            const template = document.createElement('template');
            template.innerHTML = data.html;
            latest.replaceChildren(template.content);
            renderedHtml = data.html;
            latest.scrollTop = scroll;
            if (id) {
                const row = latest.querySelector('[data-notification-id="' + CSS.escape(id) + '"]');
                const control = reading && row?.querySelector('[data-notification-read]');
                (control || row?.querySelector('a.notification-entry') ||
                    panel.querySelector('[aria-pressed="true"]') || dropdown.querySelector('summary'))?.focus({preventScroll:true});
            }
        } catch (cause) {
            if (cause.name !== 'AbortError') error(cause.message);
        } finally {
            if (pending === request) {
                pending = null;
                latest.removeAttribute('aria-busy');
            }
        }
    }
    function markRows(id = null, upTo = Infinity) {
        document.querySelectorAll('[data-notification-id]').forEach(row => {
            if (id !== null && row.dataset.notificationId !== id || Number(row.dataset.notificationId) > upTo) return;
            const list = row.closest('[data-notification-state], [data-notification-latest]');
            if (list?.dataset.notificationState === 'unread' || list === latest && filter === 'unread') {
                if (row.contains(document.activeElement)) {
                    const fallback = list === latest ? panel.querySelector('[data-notification-filter="unread"]') :
                        list.closest('main').querySelector('select[name="state"]');
                    fallback?.focus();
                }
                const group = row.closest('.notification-group');
                row.remove();
                if (!group.querySelector('.notification-item')) group.remove();
                if (!list.querySelector('.notification-item')) {
                    const empty = document.createElement('p');
                    empty.className = 'notification-empty';
                    empty.textContent = panel.dataset.emptyLabel;
                    list.append(empty);
                }
                return;
            }
            row.classList.remove('notification-unread');
            row.querySelector('[data-notification-dot]')?.remove();
            const read = row.querySelector('[data-notification-read]');
            if (read === document.activeElement) {
                const entry = row.querySelector('a.notification-entry');
                if (entry) entry.focus();
                else { row.tabIndex = -1; row.focus(); }
            }
            read?.remove();
        });
    }
    const close = restore => {
        dropdown.open = false;
        if (restore) dropdown.querySelector('summary')?.focus();
    };
    document.addEventListener('keydown',event => {
        if (dropdown.open && event.key === 'Escape') { event.preventDefault(); close(true); }
    });
    document.addEventListener('click',async event => {
        if (dropdown.open && !dropdown.contains(event.target)) close(false);
        if (event.target.closest('[data-notification-close]')) { close(true); return; }
        const tab = event.target.closest('[data-notification-filter]');
        if (tab) {
            filter = tab.dataset.notificationFilter;
            panel.querySelectorAll('[data-notification-filter]').forEach(button=>button.setAttribute('aria-pressed',String(button===tab)));
            void load();
            return;
        }
        const read = event.target.closest('[data-notification-read]');
        const all = event.target.closest('[data-notification-read-all]');
        const link = event.target.closest('[data-notification-open]');
        if (!read && !all && !link) return;
        if (link && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)) return;
        if (link && !link.closest('.notification-unread')) return;
        event.preventDefault();
        const button = read || all;
        if (mutating || button?.disabled) return;
        const restoreFocus = button && document.activeElement === button;
        mutating = true;
        revision++;
        pending?.abort();
        if (button) button.disabled = true;
        let update;
        try {
            if (all) {
                const snapshot = await api('/api/notifications');
                if (snapshot.items.length) {
                    const upTo = snapshot.items[0].id;
                    const result = await api('/api/notifications/read-all',{up_to:upTo});
                    update = {unread:result.unread,read:{through:Number(upTo)}};
                } else update = {unread:snapshot.unread};
            } else {
                const id = read?.dataset.notificationRead || link.dataset.notificationOpen;
                const result = await api('/api/notifications/'+id+'/read',{});
                update = {unread:result.unread,read:{id}};
            }
            update = {...update,accountId:account,at:now()};
            error('');
        } catch (cause) { error(cause.message); }
        finally {
            mutating = false;
            if (button) button.disabled = false;
            if (restoreFocus && document.activeElement === document.body) button.focus({preventScroll:true});
            if (update) apply(update,{share:true,refresh:!link});
            if (queued) {
                apply(queued);
                queued = null;
            }
            counter(currentCount);
            if (update && link) window.location.assign(link.href);
        }
    });
    dropdown.addEventListener('toggle',() => { if(dropdown.open) void load(); else pending?.abort(); });
    document.addEventListener('notifications:poll',({detail}) => {
        apply({accountId:detail.accountId,unread:detail.notifications,cursor:detail.latestNotification,at:detail.requestedAt},{share:true});
        if (detail.accountId === account && dropdown.open && !pending && !mutating) void load();
    });
})();
