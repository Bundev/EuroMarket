const db=require('../config/db');
const logError=require('./logError');

const steps=['click','start','category','location','content','price','attributes','photos','preview','submit','error'];
const accounts=new Map();
let installed,expires=0;

function enabled() {
    if(installed&&expires>Date.now())return installed;
    expires=Date.now()+30000;
    installed=db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('seller_visitor_links','seller_editor_steps')")
        .then(([[row]])=>Number(row.n)===2).catch(error=>{installed=undefined;throw error;});
    return installed;
}

function identity(req) {
    const visits=require('./siteVisits');
    const prefetch=require('./catalogSearchMeasurement').prefetch;
    if((process.env.NODE_ENV==='test'&&process.env.ANALYTICS_TEST_TRACKING!=='1')||
        visits.isBot(req.get('User-Agent'))||(req.method==='GET'&&prefetch(req))||req.session?.restrictedUserId||
        (req.session?.user?.role&&req.session.user.role!=='user'))return null;
    return visits.identity(req);
}

async function bind(hash,userId) {
    if(!hash||!userId||!await enabled())return;
    const key=hash.toString('hex'), now=Date.now();
    if(accounts.get(key)>now)return;
    const [[account]]=await db.execute("SELECT role='user' AND email NOT LIKE '%.invalid' AND email NOT LIKE '%.test' AS eligible FROM users WHERE id=?",[userId]);
    if(!account)return;
    if(!Number(account.eligible)){
        await withdraw(hash);
        accounts.set(key,now+60000);
        return;
    }
    const [linked]=await db.execute(
        "INSERT IGNORE INTO seller_visitor_links (visitor_hash,user_id,linked_at) SELECT v.visitor_hash,u.id,UTC_TIMESTAMP(3) "+
        "FROM site_visitors v JOIN users u ON u.id=? AND u.role='user' AND u.email NOT LIKE '%.invalid' AND u.email NOT LIKE '%.test' "+
        'WHERE v.visitor_hash=? AND v.seller_analytics_excluded=0',[userId,hash]);
    if(!linked.affectedRows){
        const [[visitor]]=await db.execute('SELECT 1 AS present FROM site_visitors WHERE visitor_hash=? AND seller_analytics_excluded=0',[hash]);
        if(!visitor)return;
    }
    if(accounts.size>=10000)accounts.clear();
    accounts.set(key,now+60000);
}

function observe(req,userId) {
    const hash=identity(req);
    if(hash&&userId)void bind(hash,userId).catch(error=>logError('SELLER_CONVERSION_LINK',error));
}

async function record(req,step) {
    if(!steps.includes(step)||step!=='click'&&!req.session?.user?.id)return;
    const hash=identity(req);
    if(!hash||!await enabled())return;
    await bind(hash,req.session?.user?.id);
    await db.execute(
        'INSERT INTO seller_editor_steps (visitor_hash,step,first_at,last_at) '+
        'SELECT visitor_hash,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3) FROM site_visitors WHERE visitor_hash=? AND seller_analytics_excluded=0 '+
        'ON DUPLICATE KEY UPDATE last_at=IF(last_at<UTC_TIMESTAMP(3)-INTERVAL 30 SECOND,VALUES(last_at),last_at)',[step,hash]);
}

async function withdraw(hash) {
    if(!hash||!await enabled())return;
    accounts.delete(hash.toString('hex'));
    await require('../config/transaction')(async connection=>{
        await connection.execute('UPDATE site_visitors SET seller_analytics_excluded=1 WHERE visitor_hash=?',[hash]);
        await connection.execute('DELETE FROM seller_editor_steps WHERE visitor_hash=?',[hash]);
        await connection.execute('DELETE FROM seller_visitor_links WHERE visitor_hash=?',[hash]);
    });
    require('../models/sellerConversion.model').invalidate();
}

module.exports={enabled,observe,record,withdraw,steps};
