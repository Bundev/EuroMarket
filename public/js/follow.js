(() => {
    const ui = window.EuroMarketText ?? (value => value);
    const token = document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    const settings = document.querySelector('[data-follow-settings]');
    if (settings && window.fetch) {
        const control = settings.elements.notify_followed_sellers;
        let saved = control.checked;
        const submit = settings.querySelector('[type="submit"]');
        submit.hidden = true;
        settings.addEventListener('submit', event => event.preventDefault());
        control.addEventListener('change', async () => {
            const enabled = control.checked;
            control.disabled = true;
            try {
                const body = new URLSearchParams({
                    _csrf: settings.elements._csrf.value,
                    notify_followed_sellers: enabled ? 'on' : 'off'
                });
                const response = await fetch(settings.action, {
                    method: 'POST', body, headers: { Accept: 'application/json' }
                });
                if (!response.ok || (await response.json()).enabled !== enabled) throw new Error();
                saved = enabled;
                window.EuroMarketToast.showKey(enabled ? 'notificationsEnabled' : 'notificationsDisabled', 'success');
            } catch {
                control.checked = saved;
                window.EuroMarketToast.showKey('followSettingsFailed', 'error');
            } finally {
                control.disabled = false;
            }
        });
    }
    document.querySelectorAll('[data-follow-seller]').forEach(button => {
        button.addEventListener('click', async () => {
            if (button.disabled) return;
            const list = button.closest('[data-following-list]');
            const following = button.getAttribute('aria-pressed') === 'true';
            if (following && list?.dataset.confirmUnfollow && !window.confirm(list.dataset.confirmUnfollow)) return;
            button.disabled = true;
            try {
                const response = await fetch('/api/following/' + encodeURIComponent(button.dataset.followSeller), {
                    method: following ? 'DELETE' : 'PUT',
                    headers: { 'X-CSRF-Token': token || '', Accept: 'application/json' }
                });
                const result = await response.json();
                if (!response.ok) {
                    window.EuroMarketToast.show(result.error || ui('Не удалось изменить подписку.'), 'error', {
                        action: response.status === 401 ? { href: '/login' } : undefined
                    });
                    return;
                }
                button.setAttribute('aria-pressed', String(result.following));
                button.textContent = result.following ? button.dataset.followingLabel : button.dataset.followLabel;
                button.title = result.following ? ui('Отписаться от продавца') : ui('Подписаться на продавца');
                button.classList.toggle('btn-primary', !result.following);
                button.classList.toggle('btn-outline-primary', result.following);
                const count = document.querySelector('[data-follower-count]');
                if (count) count.textContent = result.total;
                if (list && !result.following) {
                    const row = button.closest('li');
                    const next = row.nextElementSibling || row.previousElementSibling;
                    row.remove();
                    const total = document.querySelector('[data-following-count]');
                    if (total) {
                        const remaining = Math.max(0, Number(total.dataset.followingCount) - 1);
                        total.dataset.followingCount = String(remaining);
                        total.textContent = new Intl.NumberFormat(document.documentElement.lang).format(remaining);
                    }
                    if (next) next.querySelector('button').focus();
                    else {
                        const empty = document.querySelector('[data-follow-empty]');
                        empty.hidden = false;
                        empty.querySelector('a').focus();
                    }
                }
                window.EuroMarketToast.showKey(result.following ? 'followed' : 'unfollowed', 'success');
            } catch {
                window.EuroMarketToast.show(ui('Не удалось изменить подписку. Повторите попытку.'), 'error');
            } finally {
                button.disabled = false;
            }
        });
    });
})();
