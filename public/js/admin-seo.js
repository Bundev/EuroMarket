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

(() => {
    const block=document.querySelector('[data-seo-audit-progress]');
    if(!block)return;
    const number = new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:1});
    async function refresh(){
        try {
            const response=await fetch(block.dataset.seoAuditProgress,{cache:'no-store',headers:{Accept:'application/json'}});
            if(response.status===401 || response.status===403 || response.status===404 || response.redirected)return;
            if(response.ok){
                const row=await response.json();
                if(row.state!==block.dataset.state){window.location.reload();return;}
                const meter=block.querySelector('progress');
                meter.max=row.planned||1;
                meter.value=row.checked;
                const percent=row.planned?Math.floor(row.checked*100/row.planned):0;
                block.querySelector('[data-seo-count]').textContent=number.format(row.checked)+' / '+number.format(row.planned)+' · '+percent+'%';
                const elapsed=row.started?Math.max(0,(Date.now()-Date.parse(row.started))/1000):0;
                block.querySelector('[data-seo-rate]').textContent=elapsed?number.format(row.checked/elapsed):'—';
                block.querySelector('[data-seo-duration]').textContent=number.format(Math.round(elapsed));
                for(const key of ['critical','warning','skipped']){
                    block.querySelector('[data-seo-'+key+']').textContent=number.format(Number(row[key])||0);
                }
            }
        } catch { /* Retry after temporary connection loss. */ }
        setTimeout(refresh,5000);
    }
    setTimeout(refresh,5000);
})();
