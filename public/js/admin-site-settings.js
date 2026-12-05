(() => {
    const form = document.querySelector('[data-site-brand-form]');
    if (!form) return;
    const errorBox = form.querySelector('[data-brand-error]');
    const locale = document.querySelector('[data-preview-language]');
    const previewAssets = [...document.querySelectorAll('[data-preview-asset]')];
    const objectUrls = new Map();

    function updatePreview() {
        const name = form.elements.name.value.trim();
        const shortName = form.elements.shortName.value.trim() || name;
        document.querySelector('[data-brand-name]').textContent = name;
        document.querySelector('[data-brand-short]').textContent = shortName;
        document.querySelector('[data-brand-tab]').textContent = name;
        document.querySelector('[data-brand-social]').textContent = name;
        document.querySelector('[data-brand-slogan]').textContent = form.elements['slogan_' + locale.value].value.trim() ||
            form.elements['slogan_' + form.dataset.publicLocale].value.trim() || locale.selectedOptions[0].dataset.slogan;

        let mainLogo = '';
        for (const image of previewAssets) {
            const slot = image.dataset.previewAsset;
            const file = form.elements[slot].files[0];
            const previous = objectUrls.get(slot);
            if (previous && previous.file !== file) {
                URL.revokeObjectURL(previous.url);
                objectUrls.delete(slot);
            }
            if (file && !objectUrls.has(slot) && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
                objectUrls.set(slot, { file, url: URL.createObjectURL(file) });
            }
            const source = objectUrls.get(slot)?.url ||
                (!form.elements['remove_' + slot]?.checked && image.dataset.original) ||
                (slot === 'mobileLogo' && mainLogo) || '';
            if (slot === 'logo') mainLogo = source;
            if (source) image.setAttribute('src', source);
            else image.removeAttribute('src');
            image.hidden = !source;
        }
        document.querySelector('[data-brand-name]').hidden = Boolean(mainLogo);
        document.querySelector('[data-brand-short]').hidden = !previewAssets.find(image => image.dataset.previewAsset === 'mobileLogo').hidden;
    }

    const footerLinks = [...form.querySelectorAll('[data-footer-link]')];
    function showLinkError(input, message = '') {
        const feedback = document.getElementById(input.getAttribute('aria-describedby'));
        feedback.textContent = message;
        feedback.hidden = !message;
        input.classList.toggle('is-invalid', Boolean(message));
        if (message) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
    }
    for (const input of footerLinks) input.addEventListener('input', () => showLinkError(input));

    form.addEventListener('input', updatePreview);
    locale.addEventListener('change', updatePreview);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('[type=submit]');
        if (button.disabled) return;
        button.disabled = true;
        errorBox.hidden = true;
        for (const input of footerLinks) showLinkError(input);
        try {
            const response = await fetch(form.action, {
                method: 'POST',
                headers: { 'Accept': 'application/json', 'X-CSRF-Token': form.dataset.csrf },
                body: new FormData(form)
            });
            const data = await response.json();
            if (!response.ok) {
                const invalid = footerLinks.filter(input => typeof data.fieldErrors?.[input.name] === 'string');
                if (!invalid.length) throw new Error(data.error);
                for (const input of invalid) showLinkError(input, data.fieldErrors[input.name]);
                invalid[0].closest('details').open = true;
                invalid[0].focus();
                button.disabled = false;
                return;
            }
            window.location.assign(data.location);
        } catch (error) {
            errorBox.textContent = error instanceof SyntaxError ? form.dataset.error : error.message || form.dataset.error;
            errorBox.hidden = false;
            button.disabled = false;
        }
    });
})();
