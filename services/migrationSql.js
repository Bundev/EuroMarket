const { createHash } = require('node:crypto');

const normalize = text => text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
const checksum = text => createHash('sha256').update(normalize(text),'utf8').digest('hex');

function split(source) {
    const text=normalize(source);
    const statements=[];
    let delimiter=';', statement='', quote='', index=0;
    while(index<text.length) {
        const char=text[index];
        if(quote) {
            statement+=char;
            index++;
            if(char==='\\' && quote!=='`' && index<text.length) statement+=text[index++];
            else if(char===quote) {
                if(text[index]===quote) statement+=text[index++];
                else quote='';
            }
            continue;
        }
        if((index===0 || text[index-1]==='\n') && !statement.trim()) {
            const end=text.indexOf('\n',index);
            const line=text.slice(index,end===-1?text.length:end);
            const directive=/^\s*DELIMITER\s+(\S+)\s*$/i.exec(line);
            if(directive) {
                if(!/^[;$\/|~!^%]{1,12}$/.test(directive[1]) || directive[1].startsWith('/*')) throw new Error('Invalid SQL delimiter');
                delimiter=directive[1];
                index=end===-1?text.length:end+1;
                continue;
            }
        }
        if(text.startsWith(delimiter,index)) {
            if(statement.trim()) statements.push(statement.trim());
            statement='';
            index+=delimiter.length;
            continue;
        }
        if(char==='#' || (text.startsWith('--',index) && (!text[index+2] || /\s/.test(text[index+2])))) {
            const end=text.indexOf('\n',index);
            index=end===-1?text.length:end;
            statement+=' ';
            continue;
        }
        if(text.startsWith('/*',index)) {
            const end=text.indexOf('*/',index+2);
            if(end===-1) throw new Error('Unterminated SQL comment');
            if(/^\/\*(?:!|M!|\+)/i.test(text.slice(index,index+5))) throw new Error('Executable SQL comments are unsupported');
            index=end+2;
            statement+=' ';
            continue;
        }
        if(char==="'" || char==='"' || char==='`') quote=char;
        statement+=char;
        index++;
    }
    if(quote || statement.trim()) throw new Error('Unterminated SQL statement');
    for(const sql of statements) {
        if(/^(?:USE|SOURCE|DELIMITER|GRANT|REVOKE|RESET|LOCK|UNLOCK|SET)\b|^(?:CREATE|DROP|ALTER)\s+(?:DATABASE|SCHEMA|USER|ROLE)\b/i.test(sql)) {
            throw new Error('Unsupported database or session command');
        }
    }
    return statements;
}

module.exports={normalize,checksum,split};
