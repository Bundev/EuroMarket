const assert=require('node:assert/strict');
const {createHash,randomBytes}=require('node:crypto');
const connections=require('../services/seoConnections');
const engines=require('../services/searchEngineIntegrations');

const origin='https://avizo-seo-fixture.example.org';
const clientId='fixture-provider-client.apps.googleusercontent.com';
const clientSecret='fixture-secret-for-google';
const refreshToken='fixture-token-from-google';
const apiKey='fixture-bing-api-key';
const redirect=origin+'/admin/seo/console/google/callback';
const json=value=>new Response(JSON.stringify(value));

async function testSetup(db,actor){
    assert.equal(process.env.NODE_ENV,'test');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    process.env.SEO_ENGINE_VAULT_KEY=randomBytes(32).toString('hex');
    try{
        assert.ok(await connections.installed());
        assert.deepEqual(connections.resources('bing','http://localhost:3000'),[]);
        assert.deepEqual(connections.resources('google','https://192.0.2.1'),[]);
        await assert.rejects(connections.save(actor,origin,{provider:'bing',mode:'bing_key',resource:'https://elsewhere.example.org/',apiKey}),
            {message:'seoConnectionDomain'});
        await connections.save(actor,origin,{provider:'google',mode:'google_oauth',resource:origin+'/',clientId,clientSecret,write:'1'});
        await connections.save(actor,origin,{provider:'bing',mode:'bing_key',resource:origin+'/',apiKey});
        assert.equal((await connections.status('google',origin)).verified,false);
        assert.equal((await connections.status('bing',origin)).verified,false);
        assert.equal((await connections.status('google',origin)).redirect,redirect);

        const session={};
        let authorizations=0,unverified=true,denyGoogle=false;
        const google={transport:async(address,options)=>{
            const url=new URL(address);
            if(url.hostname==='oauth2.googleapis.com'){
                const body=options.body;
                assert.equal(body.get('client_secret'),clientSecret);
                if(body.get('grant_type')==='authorization_code'){
                    authorizations++;
                    assert.equal(body.get('redirect_uri'),redirect);
                    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),oauth.searchParams.get('code_challenge'));
                    return json({access_token:'fixture-first-access',refresh_token:refreshToken,scope:'https://www.googleapis.com/auth/webmasters'});
                }
                assert.equal(body.get('refresh_token'),refreshToken);
                return json({access_token:'fixture-refresh-access'});
            }
            assert.equal(url.hostname,'www.googleapis.com');
            assert.equal(options.headers.Authorization,'Bearer fixture-refresh-access');
            return json({permissionLevel:denyGoogle?'siteUnverifiedUser':'siteOwner'});
        }};
        const bing={transport:async address=>{
            const url=new URL(address);
            assert.equal(url.hostname,'ssl.bing.com');
            assert.equal(url.searchParams.get('apikey'),apiKey);
            return json({d:[{Url:origin+'/',IsVerified:!unverified}]});
        }};
        await assert.rejects(connections.startGoogle(actor,origin,session),{message:'seoConnectionExternalOff'});
        const oauth=new URL(await connections.startGoogle(actor,origin,session,google));
        assert.equal(oauth.origin,'https://accounts.google.com');
        assert.equal(oauth.searchParams.get('redirect_uri'),redirect);
        assert.equal(oauth.searchParams.get('access_type'),'offline');
        const query={state:oauth.searchParams.get('state'),code:'fixture-authorization-code'};
        await assert.rejects(connections.finishGoogle(actor,origin,session,{...query,state:'wrong'},google),{message:'seoConnectionState'});
        await assert.rejects(connections.finishGoogle(actor+1,origin,session,query,google),{message:'seoConnectionState'});
        await connections.finishGoogle(actor,origin,session,query,google);
        await assert.rejects(connections.finishGoogle(actor,origin,session,query,google),{message:'seoConnectionState'});
        assert.equal(authorizations,1);
        assert.equal((await connections.status('google',origin)).verified,false);
        await engines.add(db,origin,'bing','verify','',actor);
        const tick=()=>engines.tick(origin,{mocks:{google,bing},schedule:false});
        assert.equal(await tick(),true);
        assert.equal(await tick(),true);
        assert.equal((await connections.status('google',origin)).verified,true);
        assert.equal((await connections.status('bing',origin)).verified,false);
        assert.equal((await connections.status('bing',origin)).error,'http_403');
        unverified=false;
        await engines.add(db,origin,'bing','verify','',actor);
        assert.equal(await tick(),true);
        assert.equal((await connections.status('bing',origin)).verified,true);
        denyGoogle=true;
        await engines.add(db,origin,'google','verify','',actor);
        assert.equal(await tick(),true);
        assert.equal((await connections.status('google',origin)).verified,false);
        assert.equal((await connections.status('google',origin)).error,'http_403');

        const [rows]=await db.query('SELECT encrypted FROM seo_engine_connections ORDER BY provider');
        assert.equal(rows.length,2);
        const [logs]=await db.query("SELECT before_state,after_state FROM admin_logs WHERE action LIKE 'seo_connection%'");
        assert.ok(logs.length>=3);
        for(const value of [clientSecret,apiKey,refreshToken]){
            assert.ok(rows.every(row=>!row.encrypted.toString('utf8').includes(value)));
            assert.ok(!JSON.stringify(logs).includes(value));
        }
        return async function verifyView(base,admin,buyer){
            const prefix=base+'/provider-setup';
            const request=(part,cookie,body)=>fetch(prefix+part,{redirect:'manual',headers:{Cookie:cookie},
                method:body?'POST':'GET',body:body&&new URLSearchParams(body)});
            const response=await request('/admin/seo?tab=console',admin);
            assert.equal(response.status,200);
            const html=await response.text();
            assert.ok(html.includes(redirect));
            for(const value of [clientSecret,apiKey,refreshToken])assert.ok(!html.includes(value));
            assert.match(html,/seo-search-console\.png/);
            assert.match(html,/seo-bing\.ico/);
            const csrf=html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)[1];
            const disconnect={provider:'google',mode:'disconnected',_csrf:csrf};
            assert.equal((await request('/admin/seo/console/connection',admin,{...disconnect,_csrf:'bad'})).status,403);
            assert.equal((await request('/admin/seo/console/connection',buyer,disconnect)).status,403);
            assert.equal((await request('/admin/seo/console/connection',admin,disconnect)).status,303);
            assert.equal((await connections.current('google',origin)).config,null);
            const [[row]]=await db.query("SELECT encrypted,mode FROM seo_engine_connections WHERE provider='google'");
            assert.deepEqual(row,{encrypted:null,mode:'disconnected'});
        };
    }catch(error){
        await cleanSetup(db);
        throw error;
    }
}

async function cleanSetup(db){
    delete process.env.SEO_ENGINE_VAULT_KEY;
    await db.execute('DELETE FROM seo_engine_jobs WHERE origin=?',[origin]);
    await db.execute('DELETE FROM seo_engine_connections WHERE origin=?',[origin]);
}

module.exports={testSetup,cleanSetup,origin};
