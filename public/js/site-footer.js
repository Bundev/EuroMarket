(() => {
    const footer = document.querySelector('.site-footer');
    if (!footer) return;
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
