import fs from 'node:fs';
const assets={};
for(const name of fs.readdirSync('web')){assets[name]=fs.readFileSync('web/'+name).toString('base64')}
fs.rmSync('dist',{recursive:true,force:true});
fs.mkdirSync('dist/server',{recursive:true});
fs.writeFileSync('dist/server/index.js','const ASSETS='+JSON.stringify(assets)+';\n'+fs.readFileSync('worker/index.js','utf8'));

fs.cpSync('drizzle','dist/drizzle',{recursive:true});
