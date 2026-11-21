(() => {
    const input = document.querySelector('#headerSearch');
    const list = document.querySelector('#headerSuggestions');
    const status = document.querySelector('[data-search-suggestion-status]');
    if (!input || !list || !status) return;

    const country = document.querySelector('#searchCountry') || input.form.elements.namedItem('country_id');
    const filterQuery = document.querySelector('[data-search-filter-query]');
    const labels = { query:'Поисковые запросы', category:'Категории', brand:'Бренды и модели', city:'Города',
        ...JSON.parse(list.dataset.labels || '{}') };
    let timer, pending, options = [], active = -1;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-expanded', 'false');

    function cancel() {
        clearTimeout(timer);
        timer = null;
        pending?.abort();
        pending = null;
    }

    function choose(item) {
        if (filterQuery && ['query','brand'].includes(item.kind)) {
            input.value = item.label;
            close();
            input.form.requestSubmit();
        } else {
            location.assign(item.url);
        }
    }

    function close() {
        cancel();
        list.hidden = true;
        list.replaceChildren();
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
        status.textContent = '';
        options = [];
        active = -1;
    }

    function mark(element, value, query) {
        const at = value.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
        if (at < 0) { element.textContent = value; return; }
        const highlight = document.createElement('mark');
        highlight.textContent = value.slice(at, at + query.length);
        element.append(value.slice(0, at), highlight, value.slice(at + query.length));
    }

    function show(items, query) {
        const groups = new Map();
        for (const item of items.slice(0, 10)) {
            if (!item || !['query','category','brand','city'].includes(item.kind) || typeof item.label !== 'string' ||
                typeof item.url !== 'string' || !/^\/(?:(?:en|uk|de|pl|fr|es|it|ru)\/)?(?:search\?|category\/[a-zA-Z0-9%_-]+\?)/.test(item.url)) continue;
            if (!groups.has(item.kind)) {
                const group = document.createElement('div');
                const caption = document.createElement('div');
                group.setAttribute('role', 'group');
                group.setAttribute('aria-label', labels[item.kind]);
                caption.className = 'search-suggestion-group';
                caption.setAttribute('aria-hidden', 'true');
                caption.textContent = labels[item.kind];
                group.append(caption);
                groups.set(item.kind, group);
            }
            const option = document.createElement('div');
            option.id = 'header-suggestion-' + options.length;
            option.className = 'search-suggestion-option';
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', 'false');
            const title = document.createElement('span');
            mark(title, item.label, query);
            option.append(title);
            if (typeof item.detail === 'string') {
                const detail = document.createElement('small');
                detail.textContent = item.detail;
                option.append(detail);
            }
            option.addEventListener('mousedown', event => event.preventDefault());
            option.addEventListener('click', () => choose(item));
            options.push({ option, item });
            groups.get(item.kind).append(option);
        }
        if (!options.length) return;
        list.replaceChildren(...groups.values());
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        status.textContent = (labels.count || 'Доступно подсказок: {count}').replace('{count}',String(options.length));
    }

    function schedule() {
        close();
        const query = input.value.trim();
        if (query.length < 2) return;
        timer = setTimeout(async () => {
            timer = null;
            const request = new AbortController();
            pending = request;
            const deadline = setTimeout(() => request.abort(), 5000);
            try {
                const params = new URLSearchParams({ q:query, country_id:country?.value || '' });
                const response = await fetch('/api/search/suggestions?' + params, { signal:request.signal });
                if (!response.ok) return;
                const data = await response.json();
                if (pending === request && !request.signal.aborted && input.value.trim() === query && Array.isArray(data.suggestions)) {
                    show(data.suggestions, query);
                }
            } catch {
                // The normal search form remains available while suggestions are unavailable.
            } finally {
                clearTimeout(deadline);
                if (pending === request) pending = null;
            }
        }, 300);
    }

    input.addEventListener('input', event => { if (!event.isComposing) schedule(); });
    input.addEventListener('compositionend', schedule);
    input.addEventListener('focus', schedule);
    country?.addEventListener('change', close);
    input.addEventListener('keydown', event => {
        if (event.key === 'Escape' && (!list.hidden || pending || timer)) {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (!list.hidden && ['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            if (active >= 0) options[active].option.setAttribute('aria-selected', 'false');
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            active = active < 0 && direction < 0 ? options.length - 1 : (active + direction + options.length) % options.length;
            const { option } = options[active];
            option.setAttribute('aria-selected', 'true');
            input.setAttribute('aria-activedescendant', option.id);
            option.scrollIntoView({ block:'nearest' });
        } else if (event.key === 'Enter' && active >= 0) {
            event.preventDefault();
            choose(options[active].item);
        } else if (event.key === 'Tab') close();
    });
    document.addEventListener('pointerdown', event => { if (!input.form.contains(event.target)) close(); });
})();
