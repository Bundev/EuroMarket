(() => {
    const form=document.querySelector('[data-market-filters]');
    if(!form)return;
    const country=form.elements.market_country,city=form.elements.market_city;
    const dateFields=form.querySelector('[data-overview-dates]');
    function update(){
        for(const option of city.options)option.hidden=Boolean(country.value&&option.dataset.country&&option.dataset.country!==country.value);
        if(city.selectedOptions[0]?.hidden)city.value='';
        dateFields.hidden=form.elements.period.value!=='custom';
    }
    country.addEventListener('change',update);
    form.elements.period.addEventListener('change',update);
    update();
})();
