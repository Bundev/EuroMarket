(() => {
    const input=document.querySelector('input[name="token"]');
    if(!input)return;
    const token=window.location.hash.slice(1);
    if(/^[A-Za-z0-9_-]{43}$/.test(token))input.value=token;
    if(window.location.hash)window.history.replaceState(null,'',window.location.pathname);
})();
