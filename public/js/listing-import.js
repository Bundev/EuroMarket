(() => {
    const upload=document.querySelector('[data-import-upload]');
    const template=document.querySelector('[data-import-template]');
    if(template){
        const category=template.elements.category;
        const subcategory=template.elements.subcategory;
        const update=()=>{
            const matching=[];
            for(const option of subcategory.options){
                const visible=!option.dataset.parent||option.dataset.parent===category.value;
                option.hidden=!visible;
                option.disabled=!visible;
                if(option.value&&visible)matching.push(option);
            }
            if(subcategory.selectedOptions[0]?.disabled)subcategory.value='';
            subcategory.disabled=!matching.length;
            for(const item of document.querySelectorAll('[data-import-reference] [data-category]')){
                item.hidden=item.dataset.category!==category.value&&item.dataset.parent!==category.value;
            }
        };
        category.addEventListener('change',update);
        update();
    }
    let selected;
    let sending=false;
    if(upload){
        const input=upload.elements.table;
        const drop=upload.querySelector('[data-import-drop]');
        const fileInfo=upload.querySelector('[data-import-file]');
        const choose=upload.querySelector('[data-import-choose]');
        const submit=upload.querySelector('[type=submit]');
        const error=upload.querySelector('[data-import-error]');
        const size=new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:1});
        const select=file=>{
            if(sending)return;
            if(file&&(!/\.(csv|xlsx)$/i.test(file.name)||!file.size||file.size>Number(upload.dataset.maxBytes))){
                error.textContent=!/\.(csv|xlsx)$/i.test(file.name)?upload.dataset.formatError:
                    file.size?upload.dataset.sizeError:error.dataset.importError;
                return;
            }
            selected=file;
            error.textContent='';
            fileInfo.hidden=!file;
            submit.disabled=!file;
            if(file){
                upload.querySelector('[data-import-name]').textContent=file.name;
                upload.querySelector('[data-import-size]').textContent=size.format(file.size/1024)+' KiB';
            }
        };
        choose.addEventListener('click',()=>input.click());
        input.addEventListener('change',()=>{if(input.files.length)select(input.files[0]);input.value='';});
        upload.querySelector('[data-import-clear]').addEventListener('click',()=>{select();choose.focus();});
        for(const name of ['dragenter','dragover','dragleave','drop']){
            drop.addEventListener(name,event=>{
                event.preventDefault();
                if(sending)return;
                if(name==='dragleave'&&drop.contains(event.relatedTarget))return;
                drop.classList.toggle('is-dragging',name==='dragenter'||name==='dragover');
                if(name==='drop'&&event.dataTransfer?.files.length){
                    if(event.dataTransfer.files.length===1)select(event.dataTransfer.files[0]);
                    else error.textContent=error.dataset.importError;
                }
            });
        }
    }
    upload?.addEventListener('submit',async event=>{
        event.preventDefault();
        const button=upload.querySelector('[type=submit]');
        const error=upload.querySelector('[data-import-error]');
        const uploading=upload.querySelector('[data-import-uploading]');
        if(sending||button.disabled||!selected)return;
        sending=true;
        const buttons=upload.querySelectorAll('button');
        for(const control of buttons)control.disabled=true;
        uploading.hidden=false;
        error.textContent='';
        try {
            const body=new FormData(upload);
            const token=body.get('_csrf');
            body.delete('_csrf');
            body.set('table',selected);
            const response=await fetch(upload.action,{method:'POST',headers:{'X-CSRF-Token':token,Accept:'application/json'},body});
            const data=await response.json().catch(()=>null);
            if(!response.ok||!data?.location)throw new Error(data?.error||error.dataset.importError);
            location.assign(data.location);
        }catch(failure){
            error.textContent=failure instanceof TypeError?error.dataset.importError:failure.message||error.dataset.importError;
            uploading.hidden=true;
            sending=false;
            for(const control of buttons)control.disabled=false;
        }
    });
    const zip=document.querySelector('[data-import-zip]');
    if(zip){
        const input=zip.elements.archive;
        const choose=zip.querySelector('[data-import-zip-choose]');
        const submit=zip.querySelector('[type=submit]');
        const error=zip.querySelector('[data-import-zip-error]');
        const spinner=zip.querySelector('[data-import-zip-progress]');
        let archive;
        choose.addEventListener('click',()=>input.click());
        input.addEventListener('change',()=>{
            const file=input.files[0];
            input.value='';
            if(!file)return;
            if(!/\.zip$/i.test(file.name)||!file.size){
                error.textContent=error.dataset.importZipError;
                return;
            }
            if(file.size>200*1024**2){
                error.textContent=error.dataset.importZipLimit;
                return;
            }
            archive=file;
            error.textContent='';
            zip.querySelector('[data-import-zip-name]').textContent=file.name;
            submit.disabled=false;
        });
        zip.addEventListener('submit',async event=>{
            event.preventDefault();
            if(submit.disabled||!archive)return;
            submit.disabled=choose.disabled=true;
            spinner.hidden=false;
            error.textContent='';
            try{
                const response=await fetch(zip.action,{method:'POST',body:archive,headers:{Accept:'application/json','Content-Type':'application/zip','X-CSRF-Token':zip.elements._csrf.value}});
                const data=await response.json().catch(()=>null);
                if(!response.ok||!data?.location)throw new Error(data?.error||error.dataset.importZipError);
                location.assign(data.location);
            }catch(failure){
                error.textContent=failure instanceof TypeError?error.dataset.importZipError:failure.message;
                spinner.hidden=true;
                submit.disabled=choose.disabled=false;
            }
        });
    }
    const progress=document.querySelector('[data-import-progress]');
    if(!progress)return;
    async function poll(){
        try{
            const response=await fetch(progress.dataset.importProgress,{cache:'no-store'});
            if([403,404].includes(response.status))return;
            if(response.ok){
                const data=await response.json();
                progress.value=data.processed;
                if(data.status==='done')return location.reload();
            }
        }catch{}
        setTimeout(poll,2000);
    }
    void poll();
})();
