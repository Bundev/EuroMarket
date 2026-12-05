const { spawn } = require('node:child_process');

const fileCodes = new Set(['EACCES','EPERM','ENOSPC','EIO','ENOENT','EBUSY','EEXIST','EMFILE','ENOTDIR','EISDIR','Z_DATA_ERROR','Z_BUF_ERROR']);
const stages = new Set(['orphaned','shutdown','timeout','launch','dump','write','integrity','files','archive','prepare']);

function safeDetail(detail) {
    if (!stages.has(detail?.stage)) return null;
    const result = {stage:detail.stage};
    if (fileCodes.has(detail.code) || Number.isSafeInteger(detail.code) && detail.code>=1000 && detail.code<=9999) result.code=detail.code;
    if (Number.isSafeInteger(detail.exitCode) && detail.exitCode>=0 && detail.exitCode<=255) result.exitCode=detail.exitCode;
    return result;
}

function failure(stage, {key='backupFailed', code, exitCode} = {}) {
    return Object.assign(new Error(key),{key,detail:safeDetail({stage,code,exitCode})});
}

function errorDetail(error, stage='prepare') {
    return safeDetail(error.detail) || safeDetail({stage,code:error.code});
}

function childProcess(executable, args, {signal, env, stdout='ignore'} = {}) {
    const child=spawn(executable,args,{shell:false,windowsHide:true,env,stdio:['ignore',stdout,'pipe']});
    let stderr='', launchError;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk=>{ if(stderr.length<8192)stderr+=(chunk.slice(0,8192-stderr.length)); });
    child.once('error',error=>{launchError=error;});
    const kill=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');};
    const closed=new Promise(resolve=>child.once('close',(exitCode,exitSignal)=>{
        signal?.removeEventListener('abort',kill);
        // Keep only the native numeric code. stderr can contain database account and schema information.
        const code=/(?:Got error:\s*|Error\s+)([1-9]\d{3})\b/i.exec(stderr)?.[1];
        resolve({code:launchError?.code || (code ? Number(code) : undefined),exitCode,exitSignal,launchError:!!launchError});
    }));
    signal?.addEventListener('abort',kill,{once:true});
    if(signal?.aborted)kill();
    return {stdout:child.stdout,closed,kill};
}

function ensureRunning(signal, timeout) {
    if(signal?.aborted)throw failure('shutdown',{key:'backupInterrupted'});
    if(timeout?.aborted)throw failure('timeout');
}

module.exports={childProcess,ensureRunning,errorDetail,failure,safeDetail};
