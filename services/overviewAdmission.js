const waiting = [];
const concurrent = 3;
const queueLimit = 32;
let running = 0;

require('./performanceMetrics').queue('overview reports', () => waiting.length);

function busy() {
    return Object.assign(new Error('Report capacity exceeded'), { code: 'ER_AVIZO_POOL_BUSY' });
}

async function run(work) {
    running++;
    try {
        return await work();
    } finally {
        running--;
        waiting.shift()?.start();
    }
}

module.exports = function runOverviewReport(work) {
    if (running < concurrent) return run(work);
    if (waiting.length >= queueLimit) return Promise.reject(busy());
    return new Promise((resolve, reject) => {
        const entry = {
            start() {
                clearTimeout(timer);
                resolve(run(work));
            }
        };
        const timer = setTimeout(() => {
            waiting.splice(waiting.indexOf(entry), 1);
            reject(busy());
        }, 10000);
        timer.unref();
        waiting.push(entry);
    });
};
