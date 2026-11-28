(() => {
    const filters = document.querySelector('[data-analytics-filters]');
    if (!filters) return;
    const period = filters.elements.namedItem('period');
    const dates = filters.querySelector('[data-analytics-dates]');

    function syncDates() {
        const custom = period.value === 'custom';
        dates.hidden = !custom;
        for (const input of dates.querySelectorAll('input')) {
            input.disabled = !custom;
            input.required = custom;
        }
    }
    period.addEventListener('change',syncDates);
    syncDates();

})();
