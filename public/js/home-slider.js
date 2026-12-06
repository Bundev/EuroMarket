(() => {
    const root=document.querySelector('[data-home-slider]');
    if(!root)return;
    const slides=[...root.querySelectorAll('[data-slide]')];
    if(!slides.length)return;
    const controls=root.querySelector('[data-slider-controls]');
    const pause=root.querySelector('[data-slider-pause]');
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const csrf=document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    const seen=new Set();
    const delay=Number(root.dataset.interval);
    let current=0, timer, hovering=false, manualPause=false, visible=false, exposure;
    let swipe=null;

    function count(slide,event) {
        if(!slide.dataset.token||!csrf)return;
        if(event==='impression'){
            if(seen.has(slide))return;
            seen.add(slide);
        }
        fetch('/api/home-slider/measure',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
            body:JSON.stringify({token:slide.dataset.token,event})}).catch(()=>{});
    }
    function playState() {
        clearTimeout(timer);
        const playing=root.dataset.auto==='1'&&!reduced.matches&&!manualPause;
        if(pause){
            pause.hidden=reduced.matches;
            pause.setAttribute('aria-label',playing?pause.dataset.pause:pause.dataset.play);
            pause.firstElementChild.textContent=playing?'Ⅱ':'▶';
        }
        const canRotate=()=>playing&&!hovering&&!root.contains(document.activeElement)&&visible&&document.visibilityState==='visible';
        if(canRotate())timer=setTimeout(()=>{if(canRotate())select(current+1,false);},delay);
    }
    function viewState() {
        clearTimeout(exposure);
        if(!visible||document.visibilityState!=='visible')return;
        const slide=slides[current];
        exposure=setTimeout(()=>{
            if(slide===slides[current]&&visible&&document.visibilityState==='visible')count(slide,'impression');
        },550);
    }
    function select(index,user) {
        if(user)manualPause=true;
        const next=(index+slides.length)%slides.length;
        if(next!==current){
            const previous=slides[current];
            const slide=slides[next];
            const template=slide.querySelector('[data-slide-picture]');
            if(template)template.replaceWith(template.content.cloneNode(true));
            previous.classList.remove('is-current');
            previous.setAttribute('aria-hidden','true');
            previous.inert=true;
            slide.classList.add('is-current');
            slide.removeAttribute('aria-hidden');
            slide.inert=false;
            current=next;
            root.querySelectorAll('[data-slider-index]').forEach(button=>button.setAttribute('aria-current',String(Number(button.dataset.sliderIndex)===current)));
            if(user)root.querySelector('[data-slider-announcement]').textContent=slide.querySelector('h1,h2').textContent;
        }
        viewState();
        playState();
    }
    root.addEventListener('click',event=>{
        const link=event.target.closest('[data-slider-click]');
        if(link){manualPause=true;playState();count(slides[current],'click');return;}
        const button=event.target.closest('button');
        if(!button)return;
        if(button===pause){manualPause=!manualPause;playState();}
        else if(button.dataset.sliderStep)select(current+Number(button.dataset.sliderStep),true);
        else if(button.dataset.sliderIndex!==undefined)select(Number(button.dataset.sliderIndex),true);
    });
    if(controls)controls.hidden=false;
    if(slides.length>1){
        root.addEventListener('pointerenter',event=>{if(event.pointerType==='mouse'){hovering=true;playState();}});
        root.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse'){hovering=false;playState();}});
        root.addEventListener('focusin',playState);
        root.addEventListener('focusout',()=>queueMicrotask(playState));
        root.addEventListener('keydown',event=>{
            if(event.altKey||event.ctrlKey||event.metaKey)return;
            const step={ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:slides.length-1}[event.key];
            if(step===undefined)return;
            event.preventDefault();
            if(event.target.closest('[data-slide]'))root.focus();
            select(step,true);
        });
        const track=root.querySelector('[data-slider-track]');
        track.addEventListener('pointerdown',event=>{
            if(event.pointerType==='touch'){swipe={id:event.pointerId,x:event.clientX,y:event.clientY};manualPause=true;playState();}
        });
        track.addEventListener('pointerup',event=>{
            if(swipe?.id!==event.pointerId)return;
            const dx=event.clientX-swipe.x,dy=event.clientY-swipe.y;
            swipe=null;
            if(Math.abs(dx)>=45&&Math.abs(dx)>Math.abs(dy)*1.25)select(current+(dx<0?1:-1),true);
        });
        track.addEventListener('pointercancel',()=>{swipe=null;});
        reduced.addEventListener('change',playState);
    }
    if('IntersectionObserver' in window){
        new IntersectionObserver(([entry])=>{
            visible=entry.intersectionRatio>=.5;
            viewState();
            playState();
        },{threshold:.5}).observe(root);
    }else{
        const update=()=>{
            const box=root.getBoundingClientRect();
            visible=Math.min(innerHeight,box.bottom)-Math.max(0,box.top)>=box.height/2;
            viewState();playState();
        };
        window.addEventListener('scroll',update,{passive:true});
        window.addEventListener('resize',update);
        update();
    }
    document.addEventListener('visibilitychange',()=>{viewState();playState();});
})();
