(() => {
    const picker = document.querySelector('[data-category-picker]');
    if (!picker) return;
    const select = document.querySelector('#listing-category');
    const open = picker.querySelector('[data-category-open]');
    const panel = picker.querySelector('#editor-category-browser');
    const search = picker.querySelector('[data-category-search]');
    const back = picker.querySelector('[data-category-back]');
    const level = picker.querySelector('[data-category-level]');
    const items = picker.querySelector('[data-category-items]');
    const current = open.querySelector('[data-category-current]');
    const emptyLabel = current.textContent;
    const currentIcon = open.querySelector('[data-category-current-icon]');
    const icons = new Map([...picker.querySelectorAll('[data-category-icon]')].map(template => [template.dataset.categoryIcon, template]));
    const nextIcon = picker.querySelector('[data-category-next-icon]');
    const nodes = new Map([...select.options].filter(option => option.value)
        .map(option => [option.value, { id:option.value, parent:option.dataset.parent, name:option.textContent.trim(), icon:option.dataset.icon }]));
    const children = new Map();
    for (const node of nodes.values()) {
        if (!nodes.has(node.parent)) node.parent = '';
        if (!children.has(node.parent)) children.set(node.parent, []);
        children.get(node.parent).push(node);
    }
    let parent = '';
    const iconFor = icon => (icons.get(icon) || icons.get('')).content.cloneNode(true);

    function trail(id) {
        const path = [];
        const seen = new Set();
        for (let node = nodes.get(id); node && !seen.has(node.id); node = nodes.get(node.parent)) {
            seen.add(node.id);
            path.unshift(node.name);
        }
        return path.join(' / ');
    }

    function sync() {
        current.textContent = trail(select.value) || emptyLabel;
        currentIcon.replaceChildren(iconFor(nodes.get(select.value)?.icon));
        open.classList.toggle('is-selected', Boolean(select.value));
        if (select.value) open.removeAttribute('aria-invalid');
    }

    function show(value) {
        panel.hidden = !value;
        open.setAttribute('aria-expanded', String(value));
        if (value) {
            parent = nodes.get(select.value)?.parent || '';
            search.value = '';
            render();
            search.focus();
        } else open.focus();
    }

    function choose(id) {
        select.value = id;
        select.dispatchEvent(new Event('change', { bubbles:true }));
        sync();
        if (select.value === id) show(false);
    }

    function render() {
        const query = search.value.trim().toLocaleLowerCase('ru');
        const options = query ? [...nodes.values()].filter(node => trail(node.id).toLocaleLowerCase('ru').includes(query)) : children.get(parent) || [];
        back.hidden = Boolean(query) || !parent;
        level.textContent = query ? (window.EuroMarketText?.("Результаты поиска:") ?? "Результаты поиска:") + ' ' + options.length : trail(parent) || 'Основные категории';
        const rows = options.map(node => {
            const row = document.createElement('div');
            row.className = 'category-picker-row';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'category-picker-option';
            const name = document.createElement('span');
            name.textContent = query ? trail(node.id) : node.name;
            button.append(iconFor(node.icon), name);
            const selected = node.id === select.value;
            if (selected) row.classList.add('is-selected');
            if (children.has(node.id) && !query) {
                button.append(nextIcon.content.cloneNode(true));
                button.addEventListener('click', () => { parent = node.id; render(); items.querySelector('button')?.focus(); });
                const pick = document.createElement('button');
                pick.type = 'button';
                pick.className = 'btn btn-sm btn-outline-secondary';
                pick.textContent = (window.EuroMarketText?.("Выбрать") ?? "Выбрать");
                pick.setAttribute('aria-label', ("" + (window.EuroMarketText?.("Выбрать") ?? "Выбрать") + " ") + node.name);
                pick.setAttribute('aria-pressed', String(selected));
                pick.addEventListener('click', () => choose(node.id));
                row.append(button,pick);
            } else {
                button.setAttribute('aria-pressed', String(selected));
                button.addEventListener('click', () => choose(node.id));
                row.append(button);
            }
            return row;
        });
        items.replaceChildren(...rows);
        if (!rows.length) items.textContent = (window.EuroMarketText?.("Категории не найдены.") ?? "Категории не найдены.");
    }

    open.addEventListener('click', () => show(panel.hidden));
    back.addEventListener('click', () => { parent = nodes.get(parent)?.parent || ''; render(); items.querySelector('button')?.focus(); });
    search.addEventListener('input', render);
    search.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
    picker.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); show(false); } });
    select.addEventListener('change', sync);
    select.hidden = true;
    picker.hidden = false;
    sync();
})();
