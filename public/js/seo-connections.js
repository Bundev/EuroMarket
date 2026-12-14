(() => {
    const anchor=location.hash.slice(1);
    if(['seo-connection-google','seo-connection-bing'].includes(anchor)){
        const panel=document.getElementById(anchor);
        if(panel)panel.open=true;
    }
    const button=document.querySelector('[data-seo-copy]');
    const input=document.getElementById('seo-google-redirect');
    const status=document.querySelector('[data-seo-copy-status]');
    if(!button||!input||!status)return;
    button.addEventListener('click',async()=>{
        status.textContent='';
        try{
            await navigator.clipboard.writeText(input.value);
            status.textContent=status.dataset.copied;
        }catch{
            input.focus();
            input.select();
        }
    });
})();
