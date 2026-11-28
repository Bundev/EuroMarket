(() => {
    const queue = document.querySelector('.mod-queue-shell, .mod-detail');
    if (!queue) return;

    const batch = queue.querySelector('#modBatch');
    const batchDialog = queue.querySelector('#modBatchDialog');
    if (batch) {
        const limit = Number(batch.dataset.limit);
        const choices = [...queue.querySelectorAll('input[name=selected][form=modBatch]')];
        const selectPage = batch.querySelector('[data-mod-page-selection]');
        const count = batch.querySelector('[data-mod-count]');
        const actions = batch.querySelectorAll('[data-mod-mode]');
        const reason = batchDialog.querySelector('textarea');
        const pageLimit = Math.min(choices.length, limit);

        function sync() {
            const selected = choices.filter(input => input.checked).length;
            count.textContent = count.dataset.label.replace('{count}', String(selected));
            selectPage.disabled = !pageLimit;
            selectPage.checked = pageLimit > 0 && selected === pageLimit;
            selectPage.indeterminate = selected > 0 && selected < pageLimit;
            for (const input of choices) input.disabled = !input.checked && selected >= limit;
            for (const action of actions) action.disabled = selected === 0;
        }

        queue.addEventListener('change', event => {
            if (event.target === selectPage) {
                if (!selectPage.checked) choices.forEach(input => { input.checked = false; });
                else {
                    const slots = pageLimit - choices.filter(input => input.checked).length;
                    choices.filter(input => !input.checked).slice(0, slots).forEach(input => { input.checked = true; });
                }
            } else if (!choices.includes(event.target)) return;
            sync();
        });
        window.addEventListener('pageshow', sync);
        batchDialog.addEventListener('close', () => {
            reason.disabled = true;
            for (const submit of batchDialog.querySelectorAll('button[name=mode]')) submit.disabled = true;
        });
        batch.addEventListener('submit', event => {
            if (!batchDialog.open || event.submitter?.form !== batch || !choices.some(input => input.checked)) {
                event.preventDefault();
                return;
            }
            if (!reason.disabled) {
                reason.value = reason.value.trim();
                if (!reason.reportValidity()) event.preventDefault();
            }
        });
        sync();
    }

    function positionMenu(menu) {
        const trigger = menu.previousElementSibling.getBoundingClientRect();
        const viewport = document.documentElement;
        const gap = 8;
        const left = Math.max(gap, Math.min(trigger.right - menu.offsetWidth, viewport.clientWidth - menu.offsetWidth - gap));
        const below = trigger.bottom + gap;
        const above = trigger.top - menu.offsetHeight - gap;
        const top = below + menu.offsetHeight <= viewport.clientHeight - gap ? below : above;
        menu.style.left = `${left}px`;
        menu.style.top = `${Math.max(gap, Math.min(top, viewport.clientHeight - menu.offsetHeight - gap))}px`;
    }

    queue.addEventListener('toggle', event => {
        if (event.newState === 'open' && event.target.matches('.mod-card-menu-items')) positionMenu(event.target);
    }, true);

    function repositionOpenMenu() {
        const menu = queue.querySelector('.mod-card-menu-items:popover-open');
        if (!menu) return;
        const trigger = menu.previousElementSibling.getBoundingClientRect();
        const area = menu.closest('.mod-queue-table')?.getBoundingClientRect();
        if (trigger.bottom <= 0 || trigger.top >= document.documentElement.clientHeight ||
            (area && (trigger.right <= area.left || trigger.left >= area.right))) {
            menu.hidePopover();
        } else {
            positionMenu(menu);
        }
    }

    window.addEventListener('scroll', repositionOpenMenu, {capture:true, passive:true});
    window.addEventListener('resize', repositionOpenMenu);

    queue.addEventListener('click', event => {
        const button = event.target.closest('[data-mod-dialog]');
        if (!button) return;
        const dialog = document.getElementById(button.dataset.modDialog);
        const mode = button.dataset.modMode;
        const title = dialog.querySelector('[data-mod-dialog-title]');
        title.textContent = title.dataset[mode];
        for (const submit of dialog.querySelectorAll('button[name=mode]')) {
            submit.hidden = submit.disabled = submit.value !== mode;
        }
        if (dialog === batchDialog) {
            const reason = dialog.querySelector('textarea');
            reason.value = '';
            reason.disabled = mode === 'approve';
            reason.required = !reason.disabled;
            reason.closest('[data-mod-batch-reason]').hidden = reason.disabled;
            dialog.querySelector('[data-mod-batch-dialog-count]').textContent = batch.querySelector('[data-mod-count]').textContent;
        }
        const menu = button.closest('.mod-card-menu-items');
        if (menu) {
            menu.hidePopover();
            dialog.addEventListener('close', () => menu.previousElementSibling.focus(), { once:true });
        }
        dialog.showModal();
    });
})();
