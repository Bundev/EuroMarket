(() => {
    const start = document.querySelector('[data-backup-start]');
    const progress = document.querySelector('[data-backup-progress]');
    const dialog = document.querySelector('[data-backup-dialog]');
    if (!start || !progress || !dialog) return;

    const startButton = start.querySelector('button');
    const passwordForm = dialog.querySelector('form');
    const confirm = dialog.querySelector('[data-backup-confirm]');
    const request = (url, options = {}) => fetch(url, {
        ...options, headers: { Accept: 'application/json' }, cache: 'no-store'
    });
    const show = message => {
        progress.textContent = message;
        progress.hidden = false;
    };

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

    async function poll(id) {
        try {
            const response = await request('/admin/backups/' + encodeURIComponent(id) + '/status');
            if ([403, 404].includes(response.status)) {
                startButton.disabled = false;
                show(progress.dataset.error);
                return;
            }
            if (!response.ok) throw new Error();
            const item = await response.json();
            show(item.message);
            if (item.status !== 'running') {
                startButton.disabled = false;
                await refreshHistory();
                return;
            }
        } catch {
            show(progress.dataset.error);
            if (!startButton.disabled) return;
        }
        setTimeout(() => poll(id), 2500);
    }

    start.addEventListener('submit', async event => {
        event.preventDefault();
        if (startButton.disabled) return;
        startButton.disabled = true;
        show(progress.dataset.running);
        try {
            const response = await request(start.action, { method: 'POST', body: new URLSearchParams(new FormData(start)) });
            const result = await response.json();
            if (!response.ok) {
                show(result.error || progress.dataset.error);
                startButton.disabled = false;
                return;
            }
            void poll(result.id);
        } catch {
            show(progress.dataset.error);
            startButton.disabled = false;
        }
    });
    if (progress.dataset.active) {
        startButton.disabled = true;
        void poll(progress.dataset.active);
    }
})();
