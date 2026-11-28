(() => {
    const more = document.querySelector('[data-category-more]');
    if (more) {
        const extra = document.querySelectorAll('[data-category-extra]');
        const setExpanded = expanded => {
            more.setAttribute('aria-expanded',String(expanded));
            more.textContent = expanded ? more.dataset.hide : more.dataset.show;
            for (const item of extra) item.hidden = !expanded;
        };
        setExpanded(false);
        more.hidden = false;
        more.addEventListener('click',() => setExpanded(more.getAttribute('aria-expanded') !== 'true'));
    }

    const sort = document.querySelector('[data-search-sort]');
    sort?.addEventListener('change',() => {
        const url = sort.selectedOptions[0]?.dataset.url;
        if (!url) return;
        if (sort.value.startsWith('price_') && !new URL(url,location.origin).searchParams.get('currency')) {
            const toggle = sort.form.querySelector('[data-filter-toggle]');
            if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
            sort.form.elements.currency.focus();
            return;
        }
        location.assign(url);
    });
})();
