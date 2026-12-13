(() => {
    function update(count) {
        if (!Number.isFinite(count)) return;
        document.querySelectorAll('[data-message-unread]').forEach(badge => {
            badge.textContent = count > 99 ? '99+' : String(count);
            badge.hidden = count <= 0;
            badge.closest('a').setAttribute('aria-label', window.EuroMarketText(count > 0 ? 'Сообщения, непрочитанных: {count}' : 'Сообщения', { count }));
        });
    }
    document.addEventListener('messages:unread', event => update(event.detail));
    const header = document.querySelector('[data-notification-account]');
    if (!header) return;
    const account = header.dataset.notificationAccount;
    const chat = document.querySelector('[data-chat-workspace]');
    const reminder = document.querySelector('[data-email-reminder-banner]');
    const channelKey = 'euromarket:message-pulse:' + account;
    const stampKey = channelKey + ':next';
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelKey) : null;
    let pending = false, stopped = false, timer, failures = 0, lastIssuedAt = 0;

    function accept(data, remote = false) {
        if (data?.accountId !== account || !Number.isFinite(data.requestedAt) || data.requestedAt <= lastIssuedAt) return;
        lastIssuedAt = data.requestedAt;
        if (reminder?.isConnected && data.emailReminderVisible === false) reminder.remove();
        update(data.unread);
        document.dispatchEvent(new CustomEvent('notifications:poll', { detail: {...data,sharedPulse:true} }));
        if (!remote) channel?.postMessage(data);
    }

    if (channel) channel.onmessage = event => accept(event.data,true);
    document.addEventListener('notifications:poll', ({detail}) => {
        if (detail.accountId !== account || detail.sharedPulse) return;
        if (detail.emailReminderVisible === false) reminder?.remove();
        // Inbox/active conversation polling already carries the counters. Reuse that response.
        if (chat) {
            setNext(Date.now()+15000);
            channel?.postMessage(detail);
        }
    });

    function nextAllowed() {
        if (!channel) return 0;
        try { return Number(localStorage.getItem(stampKey)) || 0; }
        catch { return 0; }
    }
    function setNext(time) {
        if (!channel) return;
        try { localStorage.setItem(stampKey,String(time)); } catch { /* Per-tab polling still works. */ }
    }
    function delay() {
        const interval = document.hidden ? 45000 : 20000;
        return Math.min(120000, interval * 2 ** failures);
    }
    function schedule(ms) {
        clearTimeout(timer);
        if (!stopped) timer=setTimeout(refresh,ms);
    }
    function stop() {
        stopped = true;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', refresh);
        window.removeEventListener('online', refresh);
        channel?.close();
    }
    async function pull() {
        const until = nextAllowed();
        if (until > Date.now()) return;
        const requestedAt = performance.timeOrigin + performance.now();
        setNext(Date.now()+15000);
        try {
            const response = await fetch('/api/messages/unread?email_reminder=1',{cache:'no-store',signal:AbortSignal.timeout(12000)});
            if (response.status===401 || response.status===403) { stop(); return; }
            if (!response.ok) throw new Error();
            const counts = await response.json();
            if (counts.accountId !== account) { stop(); return; }
            failures=0;
            accept({...counts,requestedAt});
        } catch {
            failures=Math.min(failures+1,3);
            setNext(Date.now()+delay());
        }
    }
    async function refresh() {
        if (pending || stopped) return;
        if (document.hidden ? header.dataset.notificationAudioReady !== 'true' : chat) {
            schedule(delay());
            return;
        }
        pending=true;
        try {
            if (channel && navigator.locks) {
                await navigator.locks.request(channelKey,{ifAvailable:true},lock=>lock ? pull() : undefined);
            } else await pull();
        } finally {
            pending=false;
            schedule(Math.max(delay(), Math.min(120000,nextAllowed()-Date.now())));
        }
    }
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    refresh();
})();
