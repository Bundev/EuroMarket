(() => {
    const upload=document.querySelector('[data-photo-batch-upload]');
    const mapping=document.querySelector('[data-photo-map]');
    async function send(form,body,contentType){
        const headers={Accept:'application/json','X-CSRF-Token':form.elements._csrf.value};
        if(contentType)headers['Content-Type']=contentType;
        const response=await fetch(form.action,{method:'POST',headers,body});
        const result=await response.json().catch(()=>null);
        if(!response.ok||!result?.location)throw new Error(result?.error||form.querySelector('[data-photo-error]').dataset.photoError);
        location.assign(result.location);
    }
    if(upload){
        const drop=upload.querySelector('[data-photo-drop]');
        const input=upload.elements.uploads;
        const submit=upload.querySelector('[type=submit]');
        const alerts=upload.querySelector('[data-photo-error]');
        const choose=upload.querySelector('[data-photo-choose]');
        const selection=upload.querySelector('[data-photo-selection]');
        const clear=upload.querySelector('[data-photo-clear]');
        const label=upload.querySelector('[data-photo-filename]');
        const progress=upload.querySelector('[data-photo-uploading]');
        let files=[],sending=false;
        function select(list){
            if(sending)return;
            const next=[...list];
            const zip=next.length===1&&/\.zip$/i.test(next[0].name);
            if(next.length>Number(upload.dataset.maxFiles)||next.reduce((sum,f)=>sum+f.size,0)>Number(upload.dataset.maxBytes)||
                (!zip&&next.some(file=>file.size>5*1024**2))){
                alerts.textContent=alerts.dataset.photoLimit;return;
            }
            if(!zip&&next.some(file=>!file.size||! /\.(?:jpe?g|png|webp)$/i.test(file.name))){
                alerts.textContent=alerts.dataset.photoError;return;
            }
            files=next;
            selection.hidden=!files.length;
            submit.disabled=!files.length;
            alerts.textContent='';
            label.textContent=files.length===1?files[0].name:files.map(file=>file.name).slice(0,3).join(', ')+(files.length>3?' +'+(files.length-3):'');
        }
        choose.addEventListener('click',()=>input.click());
        clear.addEventListener('click',()=>{select([]);choose.focus();});
        input.addEventListener('change',()=>{if(input.files.length)select(input.files);input.value='';});
        for(const type of ['dragenter','dragover','dragleave','drop']){
            drop.addEventListener(type,event=>{
                event.preventDefault();
                if(sending||type==='dragleave'&&drop.contains(event.relatedTarget))return;
                drop.classList.toggle('is-dragging',type==='dragenter'||type==='dragover');
                if(type==='drop'&&event.dataTransfer?.files.length)select(event.dataTransfer.files);
            });
        }
        upload.addEventListener('submit',async event=>{
            event.preventDefault();
            if(sending||!files.length)return;
            sending=true;
            submit.disabled=choose.disabled=clear.disabled=true;
            progress.hidden=false;
            alerts.textContent='';
            const action=new URL(upload.action);
            try{
                if(files.length===1&&/\.zip$/i.test(files[0].name)){
                    const name=files[0].name;
                    action.searchParams.set('name',name);
                    upload.action=action;
                    await send(upload,files[0],'application/zip');
                }else{
                    const body=new FormData();
                    for(const file of files)body.append('photos',file);
                    await send(upload,body);
                }
            }catch(error){
                alerts.textContent=error instanceof TypeError?alerts.dataset.photoError:error.message;
                progress.hidden=true;
                submit.disabled=choose.disabled=clear.disabled=sending=false;
            }
        });
    }
    mapping?.addEventListener('submit',async event=>{
        event.preventDefault();
        const button=mapping.querySelector('button');
        if(button.disabled)return;
        button.disabled=true;
        const errors=mapping.querySelector('[data-photo-error]');
        const entries=[...mapping.querySelectorAll('[data-photo-row]')].map(row=>({
            id:row.dataset.photoRow,target:row.querySelector('[data-photo-target]').value,
            order:Number(row.querySelector('[data-photo-order]').value),
            cover:row.querySelector('[data-photo-cover]').checked,exclude:row.querySelector('[data-photo-exclude]').checked
        }));
        try{await send(mapping,JSON.stringify({entries,mode:mapping.elements.mode.value}),'application/json');}
        catch(error){errors.textContent=error instanceof TypeError?errors.dataset.photoError:error.message;button.disabled=false;}
    });
})();
