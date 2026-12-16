const listingKinds=['listing_create','listing_edit','listing_submit','listing_publish'];
const activityKinds=[...listingKinds,'message','deal'];
const definitions={
    chatTemplate:{kinds:['message'],weight:38,threshold:4,minutes:30,confidence:.85},
    chatBroadcast:{kinds:['message'],weight:42,threshold:6,minutes:30,confidence:.8},
    chatAutomation:{kinds:['message'],weight:30,threshold:5,minutes:15,confidence:.7},
    chatAfterSignup:{kinds:['message'],weight:24,threshold:4,minutes:1440,confidence:.65},
    chatRecidivism:{kinds:['message'],weight:60,threshold:1,minutes:20160,confidence:.95},
    chatDenied:{kinds:['message'],weight:62,threshold:1,minutes:30,confidence:1},
    chatSensitive:{kinds:['message'],weight:46,threshold:1,minutes:30,confidence:.9},
    chatAdvance:{kinds:['message'],weight:15,threshold:1,minutes:30,confidence:.75},
    chatOpenBurst:{kinds:['chat_open'],weight:24,threshold:8,minutes:15,confidence:.65},
    unfamiliarLogin:{kinds:['login_unfamiliar'],weight:18,threshold:1,minutes:60,confidence:.8},
    frequentLogin:{kinds:['login_ok','login_unfamiliar'],weight:34,threshold:8,minutes:60,confidence:.75},
    afterRecovery:{kinds:[...activityKinds,'contact','login_unfamiliar'],weight:28,threshold:1,minutes:120,confidence:.8},
    failedLogin:{kinds:['login_failed'],weight:52,threshold:5,minutes:30,confidence:.9},
    rateLimitBurst:{kinds:['mass_activity'],weight:55,threshold:3,minutes:30,confidence:.6},
    signupBurst:{kinds:['register'],weight:66,threshold:6,minutes:60,confidence:.5},
    publishBurst:{kinds:['listing_submit','listing_publish'],weight:40,threshold:5,minutes:60,confidence:.85},
    duplicateListing:{kinds:listingKinds,weight:38,threshold:3,minutes:1440,confidence:.85},
    repeatedMessage:{kinds:['message'],weight:52,threshold:4,minutes:30,confidence:.9},
    suspiciousLink:{kinds:[...listingKinds,'message'],weight:26,threshold:1,minutes:60,confidence:.75},
    contactChurn:{kinds:['contact'],weight:45,threshold:3,minutes:1440,confidence:.85},
    repeatViolation:{kinds:activityKinds,weight:42,threshold:2,minutes:20160,confidence:1},
    unusualActivity:{kinds:activityKinds,weight:34,threshold:8,minutes:60,confidence:.65}
};
const ruleNames=Object.keys(definitions);
const eventTypes={register:'account',login_ok:'account',login_failed:'account',login_unfamiliar:'account',contact:'account',password_reset:'account',password_recovered:'account',
    listing_create:'listing',listing_edit:'listing',listing_submit:'listing',listing_publish:'listing',listing_analysis:'listing',message:'message',message_report:'message',chat_open:'message',
    report:'listing',report_seller:'account',report_review:'deal',deal:'deal',mass_activity:'account'};

function effective(overrides={}){
    return Object.fromEntries(ruleNames.map(name=>[name,{...definitions[name],enabled:true,mode:'observe',...overrides[name]}]));
}

async function count(conn,event,rule,where,values,{distinct=null,older=false}={}){
    const projection=distinct||'id';
    const columns=distinct?'DISTINCT '+projection:projection;
    const time=older?'created_at<TIMESTAMPADD(MINUTE,-?,?) AND created_at>=TIMESTAMPADD(DAY,-14,?)':
        'created_at>=TIMESTAMPADD(MINUTE,-?,?) AND created_at<=?';
    const [[row]]=await conn.query('SELECT COUNT(*) AS n FROM (SELECT '+columns+' FROM anti_fraud_events WHERE '+where+
        ' AND id<=? AND '+time+' LIMIT 1001) AS bounded',
        [...values,event.id,rule.minutes,event.stamp,event.stamp]);
    return Number(row.n);
}
async function evidence(conn,name,rule,event,chat){
    if(chat&&Object.hasOwn(chat.values,name))return chat.values[name];
    const account=event.account_id;
    if(name==='failedLogin'){
        const field=event.subject_hash?'subject_hash':'source_hash',value=event.subject_hash||event.source_hash;
        return value?count(conn,event,rule,'kind=? AND '+field+'=?',['login_failed',value]):0;
    }
    if(name==='rateLimitBurst')return event.source_hash?count(conn,event,rule,'kind=? AND source_hash=?',['mass_activity',event.source_hash]):0;
    if(name==='signupBurst')return event.source_hash?count(conn,event,rule,'kind=? AND source_hash=?',['register',event.source_hash]):0;
    if(name==='suspiciousLink')return Number(event.risky_link);
    if(!account)return 0;
    if(name==='unfamiliarLogin')return 1;
    if(name==='frequentLogin')return count(conn,event,rule,'account_id=? AND kind=?',[account,'login_ok']);
    if(name==='afterRecovery')return count(conn,event,rule,'account_id=? AND kind=?',[account,'password_recovered']);
    if(name==='chatOpenBurst')return count(conn,event,rule,'account_id=? AND kind=?',[account,'chat_open'],{distinct:'object_id'});
    if(name==='publishBurst')return count(conn,event,rule,'account_id=? AND kind=?',[account,event.kind],{distinct:'object_id'});
    if(name==='contactChurn')return count(conn,event,rule,'account_id=? AND kind=?',[account,'contact']);
    if(name==='duplicateListing'){
        const base=[account,listingKinds,event.object_id];
        const clause='account_id=? AND kind IN (?) AND object_id<>?';
        const titles=event.title_hash?await count(conn,event,rule,clause+' AND title_hash=?',[...base,event.title_hash],{distinct:'object_id'}):0;
        const descriptions=event.content_hash?await count(conn,event,rule,clause+' AND content_hash=?',[...base,event.content_hash],{distinct:'object_id'}):0;
        return 1+Math.max(titles,descriptions);
    }
    if(name==='repeatedMessage')return event.content_hash?
        count(conn,event,rule,'account_id=? AND kind=? AND content_hash=?',[account,'message',event.content_hash]):0;
    if(name==='repeatViolation'){
        const [[row]]=await conn.execute("SELECT COUNT(*) AS n FROM (SELECT id FROM anti_fraud_cases WHERE account_id=? "+
            "AND review_result='confirmed' AND resolution_at BETWEEN TIMESTAMPADD(MINUTE,-?,?) AND ? LIMIT 1001) AS bounded",
            [account,rule.minutes,event.stamp,event.stamp]);
        return Number(row.n);
    }
    if(name==='unusualActivity'){
        const where='account_id=? AND kind IN (?)',values=[account,activityKinds];
        const recent=await count(conn,event,rule,where,values);
        if(recent<rule.threshold)return 0;
        const baseline=await count(conn,event,rule,where,values,{older:true});
        const expected=baseline*rule.minutes/Math.max(1,20160-rule.minutes);
        return baseline>=5&&baseline<=1000&&recent>=4*Math.max(expected,1)?recent:0;
    }
    return 0;
}

function level(score,policy){
    return score>=policy.critical?'critical':score>=policy.high?'high':score>=policy.medium?'medium':'low';
}

async function scoreEvent(conn,event,policy,rules,chat){
    const reasons=[];
    for(const [name,rule] of Object.entries(rules)){
        if(!rule.enabled||!rule.kinds.includes(event.kind))continue;
        const observed=await evidence(conn,name,rule,event,chat);
        if(observed<rule.threshold)continue;
        const freshness=Math.max(.25,2**(-Math.max(0, Number(event.age_minutes))/rule.minutes));
        const repetition=Math.min(1.2,1+.1*Math.log2(observed/rule.threshold));
        const contribution=Math.round(Math.min(rule.weight,rule.weight*rule.confidence*freshness*repetition));
        if(contribution>0)reasons.push({rule:name,observed,threshold:rule.threshold,minutes:rule.minutes,weight:rule.weight,confidence:rule.confidence,contribution});
    }
    const score=Math.min(100,reasons.reduce((total,reason)=>total+reason.contribution,0));
    return {score,level:level(score,policy),reasons};
}
module.exports={definitions,ruleNames,eventTypes,effective,level,scoreEvent};
