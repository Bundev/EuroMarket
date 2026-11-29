(() => {
    const dialog = document.getElementById('report-decision');
    if (!dialog) return;
    const form = dialog.querySelector('form');
    document.addEventListener('click', event => {
        const trigger = event.target.closest('[data-report-dialog]');
        if (!trigger) return;
        form.reset();
        form.action = trigger.dataset.action;
        form.querySelector('[data-report-mode]').value = trigger.dataset.mode;
        form.elements.request_key.value = trigger.dataset.key;
        if (form.elements.version) form.elements.version.value = trigger.dataset.version;
        dialog.querySelector('h2').textContent = trigger.getAttribute('aria-label') || trigger.textContent.trim();
        dialog.showModal();
    });
    for (const button of dialog.querySelectorAll('[data-report-close]')) {
        button.addEventListener('click', () => dialog.close());
    }
})();
