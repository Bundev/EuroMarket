(() => {
    function init(root = document) {
    const form = root.querySelector('[data-overview-period]');
    for (const block of root.querySelectorAll('[data-overview-url]')) {
        block.addEventListener('toggle',async()=>{
            if(!block.open || block.getAttribute('aria-busy')==='true')return;
            block.setAttribute('aria-busy','true');
            try {
                const url=new URL(block.dataset.overviewUrl,location.href);
                url.searchParams.set('overview_block',block.id);
                url.hash='';
                const response=await fetch(url,{cache:'no-store'});
                if(!response.ok)throw new Error();
                const source=new DOMParser().parseFromString(await response.text(),'text/html').getElementById(block.id);
                if(!source)throw new Error();
                const replacement=document.importNode(source,true);
                replacement.open=block.open;
                block.replaceWith(replacement);
                init(replacement);
            } catch { /* The normal report link remains available. */ }
            finally { block.removeAttribute('aria-busy'); }
        });
    }

    if(form) {
    const dates = form.querySelector('[data-overview-dates]');
    const syncPeriod = () => {
        dates.hidden = form.elements.period.value !== 'custom';
        for (const input of dates.querySelectorAll('input')) input.disabled = dates.hidden;
    };
    form.elements.period.addEventListener('change', syncPeriod);
    syncPeriod();
    }

    for (const filters of root.querySelectorAll('[data-location-filters]')) {
        const country=filters.querySelector('[data-filter-country]'), city=filters.querySelector('[data-filter-city]');
        const sync=()=>{
            for(const option of city.options){
                option.hidden=option.disabled=Boolean(country.value && option.dataset.country && option.dataset.country!==country.value);
            }
            if(city.selectedOptions[0]?.disabled)city.value='';
        };
        country.addEventListener('change',sync);
        sync();
    }

    const locale = document.documentElement.lang;
    const date = new Intl.DateTimeFormat(locale,{timeZone:'UTC',month:'short',day:'numeric'});
    const number = new Intl.NumberFormat(locale);
    const colors = ['#2458a6','#047857','#a23b76','#8454b4'];

    for (const chart of root.querySelectorAll('[data-overview-chart]')) {
        const points = JSON.parse(chart.dataset.points);
        const labels = JSON.parse(chart.dataset.labels);
        const canvas = chart.querySelector('canvas');
        const output = chart.querySelector('output');
        const context = canvas.getContext('2d');
        if (!context) continue;
        const max = Math.ceil(Math.max(4,...points.flatMap(point=>point.slice(1).filter(value=>value!==null)))/4)*4;
        let selected = -1;
        const left = 45;
        const right = 12;
        function draw() {
            const width = canvas.clientWidth, height = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
            if (!width || !height) return;
            canvas.width = Math.round(width*ratio);
            canvas.height = Math.round(height*ratio);
            context.scale(ratio,ratio);
            const x = i => left + (width-left-right) * (points.length===1 ? .5 : i/(points.length-1));
            const y = value => 12 + (height-39)*(1-value/max);
            context.font = '12px system-ui';
            context.fillStyle = '#526178';
            context.textAlign = 'right';
            context.strokeStyle = '#e0e8f1';
            for (let tick=0;tick<=4;tick++) {
                const value=max*tick/4;
                context.beginPath();
                context.moveTo(left,y(value));
                context.lineTo(width-right,y(value));
                context.stroke();
                context.fillText(number.format(value),left-6,y(value)+4,left-8);
            }
            context.textAlign = 'left';
            context.fillText(date.format(new Date(points[0][0])),left,height-7);
            if (points.length>1) {
                context.textAlign = 'right';
                context.fillText(date.format(new Date(points.at(-1)[0])),width-right,height-7);
            }
            if (selected>=0) {
                context.beginPath();
                context.moveTo(x(selected),y(max));
                context.lineTo(x(selected),y(0));
                context.stroke();
            }
            labels.forEach((_,index) => {
                context.strokeStyle = context.fillStyle = colors[index];
                context.lineWidth = 2;
                context.beginPath();
                let previous = false;
                points.forEach((point,i) => {
                    const value = point[index+1];
                    if (value!==null) {
                        if (previous) context.lineTo(x(i),y(value));
                        else context.moveTo(x(i),y(value));
                    }
                    previous = value!==null;
                });
                context.stroke();
                points.forEach((point,i) => {
                    const value = point[index+1];
                    if (value!==null && (i===selected || points.length<3 || !previousPoint(i,index)&&!nextPoint(i,index))) {
                        context.beginPath();
                        context.arc(x(i),y(value),3,0,Math.PI*2);
                        context.fill();
                    }
                });
            });
        }
        const previousPoint = (i,index) => i>0 && points[i-1][index+1]!==null;
        const nextPoint = (i,index) => i+1<points.length && points[i+1][index+1]!==null;
        function select(index) {
            selected = Math.max(0,Math.min(points.length-1,index));
            const point = points[selected];
            output.textContent = [date.format(new Date(point[0])),
                ...labels.map((label,i)=>label+' · '+(point[i+1]===null?'—':number.format(point[i+1])))].join('  |  ');
            draw();
        }
        canvas.addEventListener('pointermove',event=>{
            select(Math.round((event.offsetX-left)/Math.max(1,canvas.clientWidth-left-right)*(points.length-1)));
        });
        canvas.addEventListener('focus',()=>select(0));
        canvas.addEventListener('keydown',event=>{
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
            event.preventDefault();
            select(event.key==='Home'?0:event.key==='End'?points.length-1:selected+(event.key==='ArrowRight'?1:-1));
        });
        canvas.addEventListener('pointerleave',()=>{
            if (document.activeElement===canvas) return;
            selected=-1;
            output.textContent='';
            draw();
        });
        new ResizeObserver(draw).observe(canvas);
    }
    }
    window.initAdminOverview = init;
    init();
})();
