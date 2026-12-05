(() => {
    const locale=document.documentElement.lang;
    const number=new Intl.NumberFormat(locale);
    let loading=false;
    document.addEventListener('change',event=>{
        const field=event.target.closest('[data-catalog-form] select');
        if(!field)return;
        if(field.name==='catalog_country')field.form.elements.catalog_city.value='';
        if(field.name==='catalog_category')field.form.elements.catalog_subcategory.value='';
        if(!loading)field.form.requestSubmit();
    });
    document.addEventListener('submit',async event=>{
        const form=event.target.closest('[data-overview-period], [data-catalog-form]');
        if(!form)return;
        event.preventDefault();
        if(loading)return;
        loading=true;
        const focused=document.activeElement?.name;
        const expanded=[...document.querySelectorAll('[data-catalog-details][open]')].map(item=>item.id);
        const button=form.querySelector('button[type="submit"],button:not([type])');
        if(button)button.disabled=true;
        try {
            const url=new URL(form.action,location.origin);
            for(const [key,value] of new FormData(form))url.searchParams.set(key,value);
            const reply=await fetch(url,{credentials:'same-origin',headers:{Accept:'text/html'}});
            if(!reply.ok)throw new Error('Request failed');
            const html=new DOMParser().parseFromString(await reply.text(),'text/html');
            const updated=html.querySelector('.admin-overview');
            const current=document.querySelector('.admin-overview');
            if(!updated||!current)throw new Error('Invalid response');
            current.replaceWith(updated);
            for(const id of expanded) {
                const item=document.getElementById(id);
                if(item)item.open=true;
            }
            history.pushState(null,'',url.pathname+url.search);
            window.initAdminOverview?.(updated);
            if(form.hasAttribute('data-catalog-form')) {
                const newForm=updated.querySelector('[data-catalog-form]');
                const target=newForm?.elements.namedItem(focused);
                target?.focus?.({preventScroll:true});
            }
        } catch {form.submit();}
        finally {loading=false;if(button?.isConnected)button.disabled=false;}
    });
    window.addEventListener('popstate',()=>location.reload());
    async function refreshOnline() {
        if(document.visibilityState!=='visible')return;
        try {
            const response=await fetch('/admin/visits/online',{credentials:'same-origin',cache:'no-store'});
            if(!response.ok)return;
            const values=await response.json();
            for(const [key,value] of Object.entries(values)) {
                const target=document.querySelector('[data-visit-online="'+key+'"]');
                if(target)target.textContent=number.format(value);
            }
        } catch { /* Keep the last known estimate. */ }
    }
    setInterval(refreshOnline,30000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshOnline()});
})();
