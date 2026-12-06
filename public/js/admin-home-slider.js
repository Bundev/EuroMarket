(() => {
    const form=document.querySelector('[data-home-slider-editor]');
    if(form){
        const campaign=form.querySelector('[data-slider-campaign]');
        const destination=form.elements.button_url;
        function updateTarget(){destination.disabled=Boolean(campaign.value);}
        campaign.addEventListener('change',updateTarget);
        updateTarget();
        form.addEventListener('submit',async event=>{
            event.preventDefault();
            const save=form.querySelector('button[type="submit"]');
            const error=form.querySelector('[data-slider-form-error]');
            if(save.disabled)return;
            save.disabled=true;
            error.hidden=true;
            try{
                const result=await fetch(form.action,{method:'POST',body:new FormData(form),headers:{
                    Accept:'application/json','X-CSRF-Token':form.elements._csrf.value
                }});
                const body=await result.json();
                if(!result.ok)throw Error(body.error || form.dataset.error);
                location.assign(body.redirect);
            }catch(cause){
                error.textContent=cause instanceof SyntaxError?form.dataset.error:cause.message;
                error.hidden=false;
            }finally{save.disabled=false;}
        });
    }
    document.addEventListener('submit',event=>{
        const action=event.target;
        if(!action.matches('[data-home-slider-actions]')||event.submitter?.value!=='remove')return;
        if(!window.confirm(action.dataset.confirm))event.preventDefault();
        else action.elements.confirmation.value='1';
    });
    const list=document.querySelector('[data-slider-order]');
    const order=document.querySelector('[data-slider-order-form]');
    const saveOrder=order?.querySelector('[data-slider-save-order]');
    if(!list||!saveOrder)return;
    let dragging;
    function refresh() {
        const rows=[...list.children];
        order.elements.order.value=rows.map(row=>row.dataset.orderId).join(',');
        saveOrder.disabled=order.elements.previous.value===order.elements.order.value;
        rows.forEach((row,index)=>{
            row.querySelector('[data-slider-move="-1"]').disabled=index===0;
            row.querySelector('[data-slider-move="1"]').disabled=index===rows.length-1;
        });
    }
    list.addEventListener('click',event=>{
        const button=event.target.closest('[data-slider-move]');
        if(!button)return;
        const row=button.closest('[data-order-id]');
        if(button.dataset.sliderMove==='-1'&&row.previousElementSibling)row.previousElementSibling.before(row);
        if(button.dataset.sliderMove==='1'&&row.nextElementSibling)row.nextElementSibling.after(row);
        refresh();
        (button.disabled ? row.querySelector('[data-slider-move]:not(:disabled)') : button)?.focus();
    });
    list.addEventListener('dragstart',event=>{
        const grip=event.target.closest('[data-slider-grip]');
        if(!grip){event.preventDefault();return;}
        dragging=grip.closest('[data-order-id]');
        event.dataTransfer.setData('text/plain',dragging.dataset.orderId);
        event.dataTransfer.effectAllowed='move';
        dragging.classList.add('is-dragging');
    });
    list.addEventListener('dragover',event=>{
        const target=event.target.closest('[data-order-id]');
        if(!dragging||!target)return;
        event.preventDefault();
        if(target===dragging)return;
        const rect=target.getBoundingClientRect();
        if(event.clientY<rect.top+rect.height/2)target.before(dragging);
        else target.after(dragging);
    });
    list.addEventListener('drop',event=>{if(dragging)event.preventDefault();});
    list.addEventListener('dragend',()=>{
        dragging?.classList.remove('is-dragging');
        dragging=null;
        refresh();
    });
    refresh();
})();
