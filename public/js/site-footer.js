(() => {
    const footer = document.querySelector('.site-footer');
    if (!footer) return;

    const logo = footer.querySelector('[data-footer-logo]');
    if (logo) {
        const name = footer.querySelector('[data-footer-brand-name]');
        const showName = () => {
            logo.hidden = true;
            name.hidden = false;
        };
        logo.addEventListener('error', showName, { once: true });
        if (logo.complete && logo.naturalWidth === 0) showName();
    }

    const narrow = window.matchMedia('(max-width: 575.98px)');
    const columns = [...footer.querySelectorAll('[data-footer-column]')];
    function updateColumns() {
        for (const column of columns) column.open = !narrow.matches;
    }
    updateColumns();
    narrow.addEventListener('change', updateColumns);
    footer.addEventListener('change', event => {
        if (event.target.matches('[data-footer-preference]')) event.target.form.requestSubmit();
    });
})();
