const registry = new Map();

function createCache(name, { limit, ttl }) {
    const entries = new Map();
    const counters = { hits: 0, misses: 0, evictions: 0 };
    registry.set(name, () => ({ name, size: [...entries.values()].filter(item => item.expires > Date.now()).length, limit, ...counters }));

    async function get(key, load) {
        const current = entries.get(key);
        if (current && (!current.ready || current.expires > Date.now())) {
            counters.hits++;
            entries.delete(key);
            entries.set(key, current);
            return current.pending;
        }
        counters.misses++;
        entries.delete(key);
        if (entries.size >= limit) {
            const reusable=[...entries].find(([,item])=>item.ready);
            if(!reusable)return load();
            entries.delete(reusable[0]);
            counters.evictions++;
        }
        const entry = { expires:0, ready:false };
        entry.pending = Promise.resolve().then(load).then(value=>{
            entry.ready=true;
            entry.expires=Date.now()+ttl;
            return value;
        }).catch(error => {
            if (entries.get(key) === entry) entries.delete(key);
            throw error;
        });
        entries.set(key, entry);
        return entry.pending;
    }

    return { get, invalidate: () => entries.clear() };
}

function coalesce(limit) {
    const inFlight = new Map();
    return (key,load)=>{
        if(inFlight.has(key))return inFlight.get(key);
        if(inFlight.size>=limit)return load();
        const pending=Promise.resolve().then(load).finally(()=>inFlight.delete(key));
        inFlight.set(key,pending);
        return pending;
    };
}

const stats = () => [...registry.values()].map(snapshot => snapshot());
module.exports = { createCache, coalesce, stats };
