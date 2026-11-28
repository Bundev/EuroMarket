(() => {
    const form = document.querySelector('[data-carrier-form]');
    if (!form) return;
    const file = form.elements.namedItem('logo');
    const remove = form.elements.namedItem('remove_logo');
    const preview = form.querySelector('[data-carrier-preview]');
    const error = form.querySelector('[data-carrier-error]');
    const button = form.querySelector('[data-carrier-save]');
    const source = preview.getAttribute('src');
    const countries = [...form.querySelectorAll('[data-carrier-country]')].map(row => ({
        code: row.dataset.carrierCountry, enabled: row.querySelector('[data-carrier-enabled]'),
        international: row.querySelector('[data-carrier-international]')
    }));
    let previewUrl;

    for (const row of countries) {
        row.enabled.addEventListener('change', () => { row.international.disabled = !row.enabled.checked; });
    }
    function showPreview() {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = file.files[0] ? URL.createObjectURL(file.files[0]) : null;
        preview.src = previewUrl || (remove?.checked ? '/images/carriers/parcel.svg' : source);
    }
    file.addEventListener('change', () => {
        if (remove && file.files.length) remove.checked = false;
        showPreview();
    });
    remove?.addEventListener('change', () => {
        if (remove.checked) file.value = '';
        showPreview();
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (button.disabled) return;
        error.hidden = true;
        button.disabled = true;
        const body = new FormData(form);
        if (!file.files.length) body.delete('logo');
        body.set('origins', JSON.stringify(countries.filter(row => row.enabled.checked)
            .map(row => ({ code: row.code, international: row.international.checked }))));
        try {
            const response = await fetch(form.action, { method: 'POST', body, redirect: 'error',
                headers: { Accept: 'application/json', 'X-CSRF-Token': document.querySelector('meta[name="favorites-csrf-token"]').content } });
            if (!response.ok) throw new Error((await response.text()).slice(0, 300));
            const { redirect } = await response.json();
            if (typeof redirect !== 'string' || !/^\/admin\/delivery\/[a-z0-9-]{1,32}$/.test(redirect)) {
                throw new Error(window.EuroMarketText('Сохранение не подтверждено. Обновите страницу.'));
            }
            window.location.assign(redirect);
        } catch (failure) {
            error.textContent = failure.message || (window.EuroMarketText?.("Не удалось сохранить перевозчика.") ?? "Не удалось сохранить перевозчика.");
            error.hidden = false;
            button.disabled = false;
        }
    });
})();
