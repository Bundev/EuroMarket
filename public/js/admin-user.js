(() => {
    const dialog = document.querySelector('[data-admin-dialog]');
    if (dialog) {
        document.querySelector('[data-admin-open]').addEventListener('click', () => dialog.showModal());
        if (new URLSearchParams(location.search).get('action') === 'status') dialog.showModal();
        dialog.querySelector('[data-admin-close]').addEventListener('click', () => dialog.close());
    }

    const table = document.querySelector('.admin-user-table');
    if (!table) return;
    table.addEventListener('toggle', event => {
        const menu = event.target;
        if (event.newState !== 'open' || !menu.matches('.admin-user-menu')) return;
        const button = menu.previousElementSibling.getBoundingClientRect();
        const { clientWidth, clientHeight } = document.documentElement;
        const gap = 8;
        const left = Math.max(gap, Math.min(button.right - menu.offsetWidth, clientWidth - menu.offsetWidth - gap));
        const below = button.bottom + gap;
        const top = below + menu.offsetHeight <= clientHeight - gap ? below : button.top - menu.offsetHeight - gap;
        menu.style.left = `${left}px`;
        menu.style.top = `${Math.max(gap, Math.min(top, clientHeight - menu.offsetHeight - gap))}px`;
    }, true);
    function closeMenu() {
        table.querySelector('.admin-user-menu:popover-open')?.hidePopover();
    }
    window.addEventListener('scroll', closeMenu, { capture: true, passive: true });
    window.addEventListener('resize', closeMenu);
    table.addEventListener('click', event => {
        const open = event.target.closest('[data-admin-role-open]');
        if (open) {
            const roleDialog = document.getElementById(open.dataset.adminRoleOpen);
            const trigger = open.closest('.admin-user-menu').previousElementSibling;
            closeMenu();
            roleDialog.addEventListener('close', () => {
                roleDialog.querySelector('form').reset();
                trigger.focus();
            }, { once: true });
            roleDialog.showModal();
        }
        event.target.closest('[data-admin-role-close]')?.closest('dialog').close();
    });
})();
