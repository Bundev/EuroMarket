for (const form of document.querySelectorAll('[data-site-info-form]')) {
    const country = form.elements.country;
    const cities = form.elements.cities || form.elements.city;
    if (country && cities) {
        const options = [...cities.options];
        const updateCities = () => {
            cities.replaceChildren(...options.filter(option => !option.dataset.country || option.dataset.country === country.value));
            cities.disabled = !country.value;
        };
        country.addEventListener('change',updateCities);
        updateCities();
    }
    const file = form.elements.files;
    if (file) {
        const caption = form.querySelector('[data-file-name]');
        file.addEventListener('change',()=>{caption.textContent=[...file.files].map(item=>item.name).join(', ');});
    }
}
