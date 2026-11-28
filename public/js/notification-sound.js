(() => {
    const header = document.querySelector('[data-notification-account]');
    if (!header) return;
    const account = header.dataset.notificationAccount;
    const settingsKey = 'euromarket:notification-sound:' + account;
    const Audio = window.AudioContext || window.webkitAudioContext;
    const parseCursor = value => typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) : null;
    let cursor = parseCursor(header.dataset.notificationCursor);
    let audio, database;
    let settings = {enabled:true,volume:50};

    function publishAvailability() {
        header.dataset.notificationAudioReady = String(settings.enabled && settings.volume > 0 && audio?.state === 'running');
    }

    function readSettings() {
        try {
            const stored = JSON.parse(localStorage.getItem(settingsKey));
            settings = {
                enabled:stored?.enabled !== false,
                volume:Number.isFinite(stored?.volume) ? Math.max(0,Math.min(100,stored.volume)) : 50
            };
        } catch {
            // Keep in-memory settings when browser storage is unavailable.
        }
        publishAvailability();
        return settings;
    }
    readSettings();

    async function unlock() {
        if (!Audio) return false;
        try {
            if (!audio) {
                audio = new Audio();
                audio.addEventListener('statechange',publishAvailability);
            }
            if (audio.state !== 'running') await audio.resume();
            publishAvailability();
            return audio.state === 'running';
        } catch { return false; }
    }

    function play(volume) {
        if (!volume || audio?.state !== 'running') return;
        const time = audio.currentTime;
        for (const [frequency,offset] of [[660,0],[880,.14]]) {
            const start = time + offset;
            const note = audio.createOscillator();
            const gain = audio.createGain();
            note.type = 'sine';
            note.frequency.value = frequency;
            gain.gain.setValueAtTime(.0001,start);
            gain.gain.exponentialRampToValueAtTime(.13*volume/100,start+.035);
            gain.gain.exponentialRampToValueAtTime(.0001,start+.46);
            note.connect(gain).connect(audio.destination);
            note.start(start);
            note.stop(start+.47);
        }
    }

    function openDatabase() {
        return new Promise((resolve,reject) => {
            const request = indexedDB.open('euromarket-notification-sound',1);
            request.onupgradeneeded = () => request.result.createObjectStore('accounts');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('Notification sound storage is blocked'));
        });
    }

    async function claim(id) {
        // One read/write transaction arbitrates between tabs of this account.
        database ||= openDatabase();
        const db = await database;
        return new Promise((resolve,reject) => {
            const transaction = db.transaction('accounts','readwrite');
            const store = transaction.objectStore('accounts');
            const entry = store.get(account);
            let won = false;
            entry.onsuccess = () => {
                const previous = entry.result;
                if (id <= (parseCursor(previous?.cursor) ?? 0n)) return;
                const now = Date.now();
                won = !previous || now - previous.playedAt >= 650;
                store.put({cursor:String(id),playedAt:won ? now : previous.playedAt},account);
            };
            transaction.oncomplete = () => resolve(won);
            transaction.onabort = () => reject(transaction.error);
        });
    }

    if (Audio) {
        const activate = event => { if (event.isTrusted && audio?.state !== 'running') void unlock(); };
        document.addEventListener('pointerup',activate,{passive:true});
        document.addEventListener('keydown',activate);
    }

    document.addEventListener('notifications:poll',async ({detail}) => {
        if (detail.accountId !== account) return;
        const latest = parseCursor(detail.latestNotification);
        if (latest === null) return;
        const previous = cursor;
        if (previous !== null && latest <= previous) return;
        cursor = latest;
        const {enabled,volume} = readSettings();
        if (previous === null || !enabled || !volume || audio?.state !== 'running') return;
        try {
            if (await claim(latest)) {
                const current = readSettings();
                if (current.enabled) play(current.volume);
            }
        } catch {
            // Without a shared claim, playing could repeat the alert in another tab.
            database = null;
        }
    });

    const panel = document.querySelector('[data-notification-sound-settings]');
    window.addEventListener('storage',event => {
        if (event.key === settingsKey || event.key === null) {
            readSettings();
            if (panel) render();
        }
    });
    if (!panel) return;
    const enabled = panel.querySelector('[type=checkbox]');
    const volume = panel.querySelector('[type=range]');
    const output = panel.querySelector('output');
    const status = panel.querySelector('[data-notification-sound-status]');
    const format = new Intl.NumberFormat(document.documentElement.lang,{style:'percent'});
    function render() {
        enabled.checked = settings.enabled;
        volume.value = settings.volume;
        output.value = format.format(settings.volume/100);
    }
    function save(change) {
        settings = {...readSettings(),...change};
        try { localStorage.setItem(settingsKey,JSON.stringify(settings)); } catch {}
        publishAvailability();
        render();
    }
    render();
    panel.disabled = false;
    enabled.addEventListener('change',() => save({enabled:enabled.checked}));
    volume.addEventListener('input',() => save({volume:Number(volume.value)}));
    panel.querySelector('button').addEventListener('click',async () => {
        status.textContent = '';
        if (await unlock()) play(settings.volume);
        else status.textContent = panel.dataset.error;
    });
})();
