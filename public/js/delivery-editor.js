window.EuroMarketDeliveryEditor = (form, category, country) => {
    const ui = window.EuroMarketText ?? (value => value);
    const root = form.querySelector('[data-delivery-editor]');
    if (!root) return null;
    const input = form.elements.namedItem('delivery');
    const notice = root.querySelector('[data-delivery-notice]');
    const unavailable = form.querySelector('[data-delivery-unavailable]');
    const preview = form.querySelector('[data-preview-delivery]');
    const catalog = JSON.parse(root.dataset.catalog);
    const entriesById = new Map([...JSON.parse(root.dataset.savedCarriers), ...catalog].map(item => [item.id, item]));
    const groups = [...root.querySelectorAll('[data-delivery-method]')].map(element => {
        const parts = key => element.querySelector('[data-delivery-' + key + ']');
        return {
            method: element.dataset.deliveryMethod, label: element.dataset.deliveryLabel,
            enabled: parts('enabled'), fields: parts('fields'), price: parts('price'),
            amount: parts('amount'), amountWrap: parts('amount-wrap'),
            estimate: parts('estimate'), terms: parts('terms'), carriers: parts('carriers')
        };
    });
    const service = () => category.selectedOptions[0]?.dataset.service === '1';
    const currency = () => country.selectedOptions[0]?.dataset.currency || '';
    const choices = method => country.value ? catalog.filter(item =>
        (item.countryId === null || String(item.countryId) === country.value) && (method !== 'international' || item.international)) : [];
    const selected = group => [...(group.carriers?.querySelectorAll('input:checked') || [])].map(field => field.value);
    const values = () => groups.filter(group => group.enabled.checked).map(group => ({
        method: group.method,
        priceType: group.price.value,
        amount: group.price.value === 'fixed' ? group.amount.value : null,
        estimate: group.estimate.value,
        terms: group.terms.value,
        carriers: selected(group)
    }));

    function renderCarriers(group, ids) {
        if (!group.carriers) return;
        const available = choices(group.method);
        const validIds = new Set(available.map(item => item.id));
        const entries = [...available, ...ids.filter(id => !validIds.has(id)).map(id => ({
            id, logoUrl: entriesById.get(id)?.logoUrl,
            name: ui('{carrier} (недоступна, снимите отметку)', { carrier: entriesById.get(id)?.name || ui('Ранее выбранная служба') })
        }))];
        group.carriers.replaceChildren(...entries.map(item => {
            const label = document.createElement('label');
            const box = document.createElement('input');
            label.className = 'delivery-carrier';
            box.type = 'checkbox';
            box.className = 'form-check-input mt-0';
            box.value = item.id;
            box.checked = ids.includes(item.id);
            label.append(box, window.EuroMarketCarrierLabel.create(item));
            return label;
        }));
        if (!entries.length) group.carriers.textContent = ui('Сначала выберите страну объявления.');
    }

    function sync() {
        for (const group of groups) {
            const enabled = !root.hidden && group.enabled.checked;
            const fixed = group.price.value === 'fixed';
            group.fields.hidden = !enabled;
            group.amountWrap.hidden = !fixed;
            for (const field of group.fields.querySelectorAll('input,select,textarea')) field.disabled = !enabled;
            group.amount.disabled = !enabled || !fixed;
            group.amount.required = enabled && fixed;
            group.amountWrap.querySelector('[data-delivery-currency]').textContent = currency();
        }
        input.value = JSON.stringify(root.hidden ? [] : values());
    }

    function apply(options) {
        root.hidden = !category.value || service();
        if (unavailable) unavailable.hidden = !service();
        for (const group of groups) {
            const option = options.find(item => item?.method === group.method);
            group.enabled.checked = Boolean(option);
            group.price.value = option?.priceType || 'negotiable';
            group.amount.value = option?.amount || '';
            group.estimate.value = option?.estimate || '';
            group.terms.value = option?.terms || '';
            renderCarriers(group, Array.isArray(option?.carriers) ? option.carriers : []);
        }
        sync();
    }

    function restore(raw) {
        try {
            const parsed = JSON.parse(raw);
            apply(Array.isArray(parsed) ? parsed : []);
        } catch { apply([]); }
    }

    function context(kind, previous, restoring = false) {
        if (restoring) return true;
        let options = values();
        if (kind === 'category' && service() && options.length) {
            if (!window.confirm(ui('Для услуг доставка не предусмотрена. Убрать выбранные условия доставки?'))) return false;
            options = [];
        }
        const countryChanged = kind === 'country' && previous !== country.value;
        const incompatible = countryChanged && options.some(item => {
            const available = new Set(choices(item.method).map(carrier => carrier.id));
            return item.carriers.some(id => !available.has(id));
        });
        if (incompatible) {
            if (!window.confirm(ui('Часть перевозчиков недоступна для новой страны. Продолжить и убрать только несовместимых перевозчиков?'))) return false;
            options = options.map(item => {
                const available = new Set(choices(item.method).map(carrier => carrier.id));
                return { ...item, carriers: item.carriers.filter(id => available.has(id)) };
            });
        }
        if (countryChanged) {
            notice.textContent = incompatible
                ? ui('Выберите перевозчиков для новой страны и проверьте стоимость: суммы не пересчитаны.')
                : ui('Проверьте стоимость доставки для новой страны. Суммы не пересчитаны.');
            notice.hidden = !options.length;
        }
        apply(options);
        return true;
    }

    function showPreview() {
        preview.hidden = root.hidden;
        preview.replaceChildren();
        if (root.hidden) return;
        const heading = document.createElement('strong');
        heading.textContent = ui('Доставка');
        preview.append(heading);
        const options = values();
        if (!options.length) {
            const text = document.createElement('p');
            text.textContent = ui('Условия доставки уточняйте у продавца');
            preview.append(text);
            return;
        }
        const list = document.createElement('ul');
        for (const option of options) {
            const item = document.createElement('li');
            const price = option.priceType === 'free' ? ui('Бесплатно') : option.priceType === 'fixed'
                ? (option.amount ? option.amount + ' ' + currency() : ui('Сумма не указана')) : ui('По договорённости');
            item.textContent = [groups.find(group => group.method === option.method).label, price,
                option.carriers.map(id => entriesById.get(id)?.name || ui('Ранее выбранная служба')).join(', '),
                option.estimate, option.terms].filter(Boolean).join(' · ');
            list.append(item);
        }
        preview.append(list);
    }

    root.addEventListener('input', sync);
    root.addEventListener('change', sync);
    restore(input.value);
    return { context, restore, showPreview, focus: () => (root.querySelector('h3') || root.closest('[data-editor-step]').querySelector('h2')).focus() };
};
