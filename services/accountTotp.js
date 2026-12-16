const {randomBytes,createHmac,hkdfSync,createCipheriv,createDecipheriv,timingSafeEqual}=require('node:crypto');
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const configured=()=>Buffer.byteLength(process.env.ACCOUNT_TOTP_KEY||'')>=32;
function key(){
    const secret=process.env.ACCOUNT_TOTP_KEY;
    if(!secret||Buffer.byteLength(secret)<32)throw new Error('ACCOUNT_TOTP_KEY_UNAVAILABLE');
    return hkdfSync('sha256',secret,'avizo-account-security-v1','totp-encryption',32);
}

function seal(id,secret){
    const nonce=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key(),nonce);
    cipher.setAAD(Buffer.from('totp:'+id));
    const ciphertext=Buffer.concat([cipher.update(secret),cipher.final()]);
    return Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]);
}
function open(id,value){
    const cipher=createDecipheriv('aes-256-gcm',key(),value.subarray(0,12));
    cipher.setAAD(Buffer.from('totp:'+id));
    cipher.setAuthTag(value.subarray(12,28));
    return Buffer.concat([cipher.update(value.subarray(28)),cipher.final()]);
}

function base32(secret){
    let bits=0,value=0,result='';
    for(const octet of secret){
        value=(value<<8)|octet;
        bits+=8;
        while(bits>=5){bits-=5;result+=alphabet[(value>>>bits)&31];}
    }
    return bits?result+alphabet[(value<<(5-bits))&31]:result;
}

function codeAt(secret,step){
    const counter=Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest=createHmac('sha1',secret).update(counter).digest();
    const offset=digest.at(-1)&15;
    return String((digest.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
}

function resolve(secret,code,last=-1,now=Date.now()){
    if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
    const supplied=Buffer.from(code);
    const step=Math.floor(now/30000);
    for(const candidate of [step,step-1,step+1]){
        if(candidate>last&&timingSafeEqual(supplied,Buffer.from(codeAt(secret,candidate))))return candidate;
    }
    return null;
}

const make=()=>randomBytes(20);
const recovery=()=>Array.from({length:10},()=>randomBytes(12).toString('hex').match(/.{6}/g).join('-'));
const recoveryHash=(id,value)=>createHmac('sha256',key()).update(JSON.stringify(['recovery',id,value])).digest();
module.exports={configured,seal,open,base32,codeAt,resolve,make,recovery,recoveryHash};
