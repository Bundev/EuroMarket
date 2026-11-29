(() => {
    for (const toggle of document.querySelectorAll('[data-filter-toggle]')) {
        const panel = document.getElementById(toggle.getAttribute('aria-controls'));
        const form = toggle.form;
        if (!panel || !form) continue;
        function setExpanded(expanded) {
            toggle.setAttribute('aria-expanded',String(expanded));
            panel.classList.toggle('is-collapsed',!expanded);
            panel.inert = !expanded;
        }
        setExpanded(panel.hasAttribute('data-filter-initially-open') || Boolean(form.querySelector('[data-filter-error]')));
        toggle.hidden = false;
        toggle.addEventListener('click',() => {
            panel.classList.add('is-animated');
            setExpanded(toggle.getAttribute('aria-expanded') !== 'true');
        });
        form.addEventListener('invalid',() => setExpanded(true),true);
    }
})();
