function size(name,fallback,max) {
    const raw=process.env[name];
    if(raw===undefined || raw==='')return fallback;
    const value=Number(raw);
    if(!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value<1 || value>max){
        throw Object.assign(new Error(name+' must be an integer from 1 to '+max),{code:'INVALID_ENVIRONMENT'});
    }
    return value;
}

module.exports={
    application:{waitForConnections:true,connectionLimit:size('DB_POOL_SIZE',10,30),queueLimit:size('DB_POOL_QUEUE_LIMIT',192,512)},
    sessions:{waitForConnections:true,connectionLimit:size('DB_SESSION_POOL_SIZE',4,12),queueLimit:size('DB_SESSION_QUEUE_LIMIT',96,512)}
};
