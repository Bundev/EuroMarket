(() => {
    const chart = document.querySelector('#analytics-chart');
    if (!chart) return;
    const points = JSON.parse(chart.dataset.series);
    const canvas = chart.querySelector('canvas');
    const context = canvas.getContext('2d');
    if (!context || !points.length) return;
    const buttons = [...document.querySelectorAll('[data-graph]')];
    const title = chart.querySelector('[data-chart-title]');
    const output = chart.querySelector('[data-chart-point]');
    const language = document.documentElement.lang;
    const dates = new Intl.DateTimeFormat(language,{timeZone:'UTC',month:'short',day:'numeric'});
    const numbers = new Intl.NumberFormat(language,{maximumFractionDigits:1});
    const colors = { views:'#2563eb', visitors:'#0369a1', favorites:'#be185d', phones:'#047857', contacts:'#7c3aed' };
    let key = 'views';
    let selected = -1;

    function draw() {
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.round(width*ratio);
        canvas.height = Math.round(height*ratio);
        context.scale(ratio,ratio);
        const left = 44, top = 16, right = width-16, bottom = height-28;
        const max = Math.max(4,...points.map(point => point[key]));
        const x = position => left+(right-left)*(points.length===1?.5:position/(points.length-1));
        const y = value => bottom-(bottom-top)*value/max;
        context.font = '12px system-ui';
        context.fillStyle = '#475569';
        context.textAlign = 'right';
        for (const tick of [0,1,2,3,4]) {
            const count = Math.round(max*tick/4);
            context.beginPath();
            context.strokeStyle = '#e2e8f0';
            context.moveTo(left,y(count));
            context.lineTo(right,y(count));
            context.stroke();
            context.fillText(numbers.format(count),left-6,y(count)+4, left-8);
        }
        context.textAlign = 'left';
        context.fillText(dates.format(new Date(points[0].day)),left,bottom+19);
        if (points.length>1) {
            context.textAlign = 'right';
            context.fillText(dates.format(new Date(points.at(-1).day)),right,bottom+19);
        }
        context.beginPath();
        context.strokeStyle = colors[key];
        context.lineWidth = 2;
        points.forEach((point,index) => index ? context.lineTo(x(index),y(point[key])) : context.moveTo(x(index),y(point[key])));
        context.stroke();
        if (selected >= 0 || points.length === 1) {
            const index = Math.max(0,selected);
            context.beginPath();
            context.fillStyle = colors[key];
            context.arc(x(index),y(points[index][key]),4,0,2*Math.PI);
            context.fill();
        }
    }

    for (const button of buttons) button.addEventListener('click', () => {
        key = button.dataset.graph;
        title.textContent = button.textContent;
        for (const item of buttons) item.setAttribute('aria-pressed',String(item===button));
        selected = -1;
        output.textContent = '';
        draw();
    });
    canvas.addEventListener('pointermove', event => {
        const fraction = (event.offsetX-44)/(canvas.clientWidth-60);
        selected = Math.max(0,Math.min(points.length-1,Math.round(fraction*(points.length-1))));
        const point = points[selected];
        output.textContent = dates.format(new Date(point.day))+' · '+numbers.format(point[key]);
        draw();
    });
    canvas.addEventListener('pointerleave', () => { selected = -1; output.textContent = ''; draw(); });
    new ResizeObserver(draw).observe(canvas);
})();
