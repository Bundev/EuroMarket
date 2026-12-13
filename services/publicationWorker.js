const { processBatch } = require('../models/publicationJob.model');
const logError = require('./logError');
const lifecycle = require('../models/listingLifecycle.model');

function start() {
    let stopped = false;
    let timer;
    let active;
    let nextLifecycle = 0;
    let nextAnalytics = 0;
    let nextEmailReminders = 0;
    const {task}=require('./performanceMetrics');
    const reminders=task('reminders',require('./emailReminders').processBatch);
    const pruneAnalytics=task('analytics',require('../models/listingAnalytics.model').prune);
    async function run() {
        if (Date.now() >= nextEmailReminders) {
            nextEmailReminders = Date.now() + 15000;
            try {
                if (await reminders()) nextEmailReminders = Date.now() + 1000;
            } catch (error) { logError('EMAIL_REMINDERS', error); }
        }
        if (Date.now() >= nextAnalytics) {
            nextAnalytics = Date.now() + 3600000;
            try { await pruneAnalytics(); }
            catch (error) { logError('ANALYTICS_RETENTION',error); }
        }
        if (Date.now() >= nextLifecycle) {
            nextLifecycle = Date.now() + 60000;
            try { await lifecycle.processBatch(); }
            catch (error) { logError('Ошибка обработки сроков объявлений:', error); }
        }
        return processBatch();
    }
    function schedule(delay) {
        if (stopped) return;
        timer = setTimeout(() => {
            active = monitoredRun().then(work => schedule(work ? 250 : 2000), error => {
                logError('Ошибка очереди публикаций:', error);
                schedule(5000);
            });
        }, delay);
        timer.unref();
    }
    const monitoredRun = task('publication',run);
    schedule(0);
    return async () => {
        stopped = true;
        clearTimeout(timer);
        await active;
    };
}

module.exports = { start };
