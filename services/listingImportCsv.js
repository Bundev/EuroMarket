const { TextDecoder } = require('node:util');
const error = () => Object.assign(new Error('listingImportInvalid'),{status:400});

function parse(buffer, limit) {
    let source;
    try { source = new TextDecoder('utf-8',{fatal:true}).decode(buffer); }
    catch { throw error(); }
    if (source.includes('\0')) throw error();
    const records = [];
    let row = [], value = '', quoted = false, closed = false, line = 1, start = 1;
    const field = () => {
        if (value.length>65535 || row.length>=100) throw error();
        row.push(value.trim());
        value = '';
        closed = false;
    };
    const finish = () => {
        field();
        if (row.some(Boolean)) records.push({line:start,cells:row});
        row = [];
        if (records.length>limit+1) throw error();
    };
    for (let i=0;i<source.length;i++) {
        const char = source[i];
        if (quoted) {
            if (char==='"' && source[i+1]==='"') { value+='"'; i++; }
            else if (char==='"') { quoted=false; closed=true; }
            else { value+=char; if(char==='\n')line++; }
        } else if (char===',') field();
        else if (char==='\n'||char==='\r') {
            if(char==='\r'&&source[i+1]==='\n')i++;
            finish();
            start=++line;
        } else if (char==='"'&&!value&&!closed) quoted=true;
        else if (closed||char==='"') throw error();
        else value+=char;
    }
    if (quoted) throw error();
    if (row.length||value||closed) finish();
    if (records.length<2) throw error();
    const [{cells:headers},...rows]=records;
    return {headers, rows};
}

function exportCsv(rows) {
    return '\ufeff'+rows.map(row=>row.map(value=>{
        let text=String(value??'');
        if (/^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(text)) text="'"+text;
        return '"'+text.replaceAll('"','""')+'"';
    }).join(',')).join('\r\n');
}

module.exports = {parse,exportCsv};
