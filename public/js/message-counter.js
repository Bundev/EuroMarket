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
    if (reminder) {
        document.addEventListener('notifications:poll', ({detail}) => {
            if (detail.accountId === account && detail.emailReminderVisible === false) reminder.remove();
        });
    }
    let loading = false;
    let stopped = false;
    function stop() {
        stopped = true;
        clearInterval(timer);
        document.removeEventListener('visibilitychange', refresh);
        window.removeEventListener('online', refresh);
    }
    async function refresh() {
        if (loading || stopped) return;
        if (document.hidden ? header.dataset.notificationAudioReady !== 'true' : chat) return;
        loading = true;
        const requestedAt = performance.timeOrigin + performance.now();
        try {
            const endpoint = '/api/messages/unread' + (reminder?.isConnected ? '?email_reminder=1' : '');
            const response = await fetch(endpoint, { cache: 'no-store' });
            if (response.status === 401 || response.status === 403) return stop();
            if (response.ok) {
                const counts = await response.json();
                if (counts.accountId !== account) return stop();
                update(counts.unread);
                document.dispatchEvent(new CustomEvent('notifications:poll', { detail: {...counts,requestedAt} }));
            }
        } catch (error) {
            // При временной потере сети сохраняем последний счётчик.
        } finally {
            loading = false;
        }
    }
    const timer = setInterval(refresh, 20000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    refresh();
})();
