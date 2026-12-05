(() => {
    for (const form of document.querySelectorAll('[data-seo-preview]')) {
        const fields = [...form.querySelectorAll('[data-seo-count]')];
        const title = form.querySelector('[data-preview-title]');
        const description = form.querySelector('[data-preview-description]');
        const update = () => {
            for (const field of fields) {
                const counter = form.querySelector('[data-count-for="' + field.name + '"]');
                if (counter) counter.textContent = [...field.value].length + ' / ' + field.maxLength;
            }
            const sample = { title: 'Sample listing', category: 'Electronics', country: 'Germany',
                city: 'Berlin', price: '100', currency: 'EUR', site_name: 'EuroMarket' };
            const expand = value => value.replace(/\{([a-z_]+)\}/g, (_, key) => sample[key] || '');
            const titleField = form.elements.namedItem('meta_title');
            const descriptionField = form.elements.namedItem('meta_description');
            if (title) title.textContent = expand(titleField?.value || form.elements.namedItem('target_path')?.value || 'EuroMarket');
            if (description) description.textContent = expand(descriptionField?.value || '…');
        };
        form.addEventListener('input', update);
        update();
    }
})();
