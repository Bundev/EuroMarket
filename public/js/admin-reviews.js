(() => {
    let busy = false;
    document.addEventListener('submit', async event => {
        const form = event.target;
        if (event.defaultPrevented || !form.matches('[data-review-action]')) return;
        event.preventDefault();
        if (busy) return;
        busy = true;
        const button = event.submitter;
        if (button) button.disabled = true;
        try {
            const response = await fetch(form.action, {
                method: 'POST',
                headers: { Accept: 'application/json' },
                body: new URLSearchParams(new FormData(form))
            });
            if (response.redirected || !response.ok) {
                const text = response.headers.get('content-type')?.startsWith('text/plain') ? await response.text() : '';
                window.EuroMarketToast.show(text || document.body.dataset.reviewRetry, 'error');
                return;
            }
            const { message } = await response.json();
            try {
                const refreshed = await fetch(location.href, { cache: 'no-store' });
                if (!refreshed.ok || refreshed.redirected) throw new Error();
                const source = new DOMParser().parseFromString(await refreshed.text(), 'text/html');
                for (const block of document.querySelectorAll('[data-review-refresh],[data-admin-count]')) {
                    const names = block.dataset;
                    const selector = names.reviewRefresh ? '[data-review-refresh="'+names.reviewRefresh+'"]' : '[data-admin-count="'+names.adminCount+'"]';
                    const updated = source.querySelector(selector);
                    if (updated) block.replaceWith(updated);
                }
                form.closest('dialog')?.close();
                if (!document.activeElement || document.activeElement === document.body) {
                    const focus = document.querySelector('[data-review-refresh="results"] [data-review-row] a, [data-review-refresh="detail"] .review-actions button');
                    focus?.focus({ preventScroll:true });
                }
                window.EuroMarketToast.show(message, 'success');
            } catch {
                location.reload();
            }
        } catch {
            window.EuroMarketToast.show(document.body.dataset.reviewRetry, 'error');
        } finally {
            busy = false;
            if (button) button.disabled = false;
        }
    });
})();
