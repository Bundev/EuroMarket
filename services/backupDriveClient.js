const drive = 'https://www.googleapis.com/drive/v3/';
const upload = 'https://www.googleapis.com/upload/drive/v3/files';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/drive.file';
const folderType = 'application/vnd.google-apps.folder';
const metadata = 'id,name,size,md5Checksum,sha256Checksum,appProperties,trashed,mimeType,ownedByMe,capabilities(canAddChildren)';
const idPattern = /^[A-Za-z0-9_-]{3,180}$/;
const fail = (key, status = 409, transient = false) => Object.assign(new Error(key), {key,status,transient});

function resumable(value) {
    try {
        const url = new URL(value);
        if (url.origin==='https://www.googleapis.com' && !url.username && !url.password && !url.hash &&
            /^\/upload\/drive\/v3\/files(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname) && url.searchParams.has('upload_id')) return url.href;
    } catch {}
    throw fail('driveBackupUnavailable');
}

function createClient(config, send = globalThis.fetch) {
    function authorize(state, challenge) {
        return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
            client_id:config.clientId,redirect_uri:config.redirect, scope, access_type:'offline',response_type:'code',
            prompt:'consent select_account', state,code_challenge:challenge,code_challenge_method:'S256'
        });
    }

    async function call(url, options = {}, accepted = []) {
        let response;
        const {timeout=30000,signal,...request}=options;
        const deadline=AbortSignal.timeout(timeout);
        try {
            response = await send(url,{...request,redirect:'manual',signal:signal?AbortSignal.any([signal,deadline]):deadline});
        } catch { throw fail('driveBackupNetwork',503,true); }
        if (response.ok || accepted.includes(response.status)) return response;
        const data = await response.json().catch(()=>({}));
        const reason = data?.error?.errors?.[0]?.reason;
        if (data?.error==='invalid_grant' || url===tokenEndpoint && response.status===401) throw fail('driveBackupAuth');
        if (response.status===401) throw fail('driveBackupNetwork',503,true);
        if (reason==='storageQuotaExceeded' || response.status===507) throw fail('driveBackupQuota');
        if (response.status===429 || response.status>=500 || ['rateLimitExceeded','userRateLimitExceeded'].includes(reason)) {
            throw fail('driveBackupNetwork',503,true);
        }
        if (response.status===404) throw fail('driveBackupMissing',404);
        throw fail('driveBackupUnavailable');
    }

    async function tokens(fields) {
        const response = await call(tokenEndpoint,{method:'POST',body:new URLSearchParams({
            ...fields,client_id:config.clientId,client_secret:config.clientSecret
        })});
        const body = await response.json();
        if (typeof body.access_token!=='string' || (body.scope && !body.scope.split(' ').includes(scope))) throw fail('driveBackupAuth');
        return body;
    }

    const exchange=(code,verifier)=>tokens({code,code_verifier:verifier,grant_type:'authorization_code',redirect_uri:config.redirect});
    const refresh=async token=>(await tokens({refresh_token:token,grant_type:'refresh_token'})).access_token;
    const api=(token,url,options={},accepted=[])=>call(url,{...options,headers:{Authorization:'Bearer '+token,...options.headers}},accepted);
    const json=async (...args)=>(await api(...args)).json();
    const postJson=(token,url,body)=>json(token,url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const fileUrl=(id,query={})=>{
        if(!idPattern.test(id))throw fail('driveBackupMissing',404);
        return drive+'files/'+id+'?'+new URLSearchParams(query);
    };

    async function account(token) {
        const {user}=await json(token,drive+'about?fields=user(displayName,emailAddress,permissionId)');
        if (!user || typeof user.permissionId!=='string') throw fail('driveBackupAuth');
        return {id:user.permissionId,label:String(user.emailAddress || user.displayName || '').slice(0,254)};
    }
    async function privateFile(token,id) {
        const {permissions,nextPageToken}=await json(token,drive+'files/'+id+'/permissions?fields=nextPageToken,permissions(type,role)&pageSize=100');
        if(nextPageToken || !Array.isArray(permissions) || !permissions.length || permissions.some(p=>p.type!=='user' || p.role!=='owner')) {
            throw fail('driveBackupPrivate');
        }
    }
    const file=(token,id)=>json(token,fileUrl(id,{fields:metadata}));
    async function folder(token,id) {
        const value=await file(token,id);
        if(value.trashed || value.mimeType!==folderType || !value.ownedByMe || !value.capabilities?.canAddChildren) throw fail('driveBackupFolderInvalid');
        await privateFile(token,id);
        return {id,name:value.name};
    }
    async function folders(token) {
        const data=await json(token,drive+'files?'+new URLSearchParams({
            q:"trashed = false and mimeType = '"+folderType+"' and 'me' in owners",
            fields:'files(id,name),nextPageToken',pageSize:'100',orderBy:'name',spaces:'drive'
        }));
        return Array.isArray(data.files)?data.files:[];
    }
    async function createFolder(token,name) {
        const created=await postJson(token,drive+'files?fields=id',{name,mimeType:folderType});
        return folder(token,created.id);
    }
    async function revoke(token) {
        await call('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token})},[400]);
    }
    async function allocate(token) {
        const body=await json(token,drive+'files/generateIds?count=1&space=drive');
        if(!idPattern.test(body.ids?.[0] || ''))throw fail('driveBackupUnavailable');
        return body.ids[0];
    }
    async function begin(token,job) {
        const url=upload+(job.replace?'/'+job.fileId:'')+'?'+new URLSearchParams({uploadType:'resumable',fields:metadata});
        const response=await api(token,url,{method:job.replace?'PATCH':'POST',headers:{
            'Content-Type':'application/json','X-Upload-Content-Type':'application/octet-stream','X-Upload-Content-Length':String(job.bytes)
        },body:JSON.stringify({...(job.replace?{}:{id:job.fileId,parents:[job.folder]}),name:job.name,
            mimeType:'application/octet-stream',appProperties:{euroMarketBackup:job.id}})},[409]);
        return response.status===409?null:resumable(response.headers.get('location'));
    }
    async function put(token,session,total,chunk,offset,signal) {
        const range=chunk ? 'bytes '+offset+'-'+(offset+chunk.length-1)+'/'+total : 'bytes */'+total;
        const response=await api(token,resumable(session),{method:'PUT',headers:{
            'Content-Range':range,'Content-Length':String(chunk?.length || 0)
        },body:chunk,signal},[308,404,410,409]);
        if([404,410,409].includes(response.status))return {restart:true};
        if(response.status===308){
            const received=response.headers.get('range');
            const match=received && /^bytes=0-([0-9]+)$/.exec(received);
            const next=match ? Number(match[1])+1 : 0;
            if(received && !match || !Number.isSafeInteger(next) || next<0 || next>=total)throw fail('driveBackupNetwork',503,true);
            return {offset:next};
        }
        return {complete:true};
    }
    async function media(token,id) {return api(token,fileUrl(id,{alt:'media'}),{timeout:2*60*60000});}
    async function trash(token,id) {
        return json(token,fileUrl(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{"trashed":true}'});
    }
    return {authorize,exchange,refresh,account,folder,folders,createFolder,revoke,allocate,begin,put,file,media,trash,privateFile};
}

module.exports={createClient,fail,idPattern};
