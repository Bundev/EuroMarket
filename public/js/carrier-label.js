(() => {
    const fallback = '/images/carriers/parcel.svg';
    window.EuroMarketCarrierLabel = {
        create(carrier) {
            const label = document.createElement('span');
            const image = document.createElement('img');
            const name = document.createElement('span');
            label.className = 'delivery-carrier-label';
            image.className = 'delivery-carrier-logo';
            image.src = carrier.logoUrl || fallback;
            image.alt = '';
            image.width = 40;
            image.height = 40;
            name.textContent = carrier.name;
            label.append(image, name);
            return label;
        }
    };
    document.addEventListener('error', event => {
        const image = event.target;
        if (image instanceof HTMLImageElement && image.classList.contains('delivery-carrier-logo') &&
            image.getAttribute('src') !== fallback) image.src = fallback;
    }, true);
})();
