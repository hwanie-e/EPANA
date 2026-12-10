'use strict';
const fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const safeScript=text=>text.replace(/<\/script/gi,'<\\/script');
let html=read('index.html');
html=html.replace(/<link\b[^>]*href=["']styles\.css["'][^>]*>/i,()=>'<style>'+read('styles.css')+'</style>');
for(const name of ['io.js','analysis.js','baseline.js','zip.js','app.js']) {
  html=html.replace(new RegExp('<script\\b[^>]*src=["\']'+name.replace('.','\\.')+'["\'][^>]*>\\s*</script>','i'),'');
}
// Inline scripts cannot use defer. Run after the body exists and preload the
// example before app initialization so the single file also works via file://.
const scripts=['io.js','analysis.js','baseline.js','zip.js','validation/example-data.js','app.js']
  .map(name=>'<script>'+safeScript(read(name))+'</script>').join('\n');
html=html.replace('</body>',()=>scripts+'\n</body>');
if(/src=["'](?:io|analysis|baseline|zip|app)\.js/.test(html)||!html.includes('root.EphysExample='))throw new Error('Standalone build did not embed all application/example scripts.');
fs.writeFileSync(path.join(__dirname,'EPANA.html'),html);
// Keep the existing local entry point working for previously shared links.
fs.writeFileSync(path.join(__dirname,'Ephys-Review.html'),html);
console.log('Built EPANA.html ('+Buffer.byteLength(html)+' bytes)');
