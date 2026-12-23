// Avvia solo una fixture HTTP locale: nessuna configurazione Meteor o credenziale.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {rspack}=require('@rspack/core');
const root=path.resolve(__dirname,'..'),fixture=path.join(root,'tests/browser-startup-fixture');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'hlc-startup-browser-'));
const modulePath=path.join(fixture,'meteor.js');
const alias=Object.fromEntries(['meteor/meteor','meteor/mongo','meteor/ejson','meteor/react-meteor-data','meteor/accounts-base'].map(name=>[name+'$',modulePath]));
alias['/imports']=path.join(root,'imports');alias['./device.js$']=path.join(fixture,'device.js');
const compiler=rspack({context:root,mode:'development',devtool:false,cache:false,target:'web',entry:'./tests/browser-startup-fixture/entry.js',
  output:{path:output,filename:'app.js',publicPath:'/'},resolve:{alias,extensions:['.js','.json'],modules:[path.join(root,'node_modules'),'node_modules']},
  module:{rules:[{test:/\.js$/,exclude:/node_modules/,loader:'builtin:swc-loader',options:{jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2015',transform:{react:{runtime:'automatic'}}}}},{test:/\.css$/,type:'css'},{test:/\.svg$/,use:['@svgr/webpack']},{test:/\.(png|jpe?g|woff2?|ttf|eot|pdf|ico)$/,type:'asset/resource'}]},experiments:{css:true}});
compiler.run((error,stats)=>compiler.close(closeError=>{
  if(error||closeError||stats.hasErrors()){console.error(error||closeError||stats.toString({all:false,errors:true}));process.exitCode=1;return;}
  const html=fs.readFileSync(path.join(root,'client/main.html'),'utf8');
  const guard=html.match(/<script id="hlc-startup-guard">[\s\S]*?<\/script>/)[0];
  const body=html.match(/<body>([\s\S]*)<\/body>/)[1];
  const attempts=new Map();
  const server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1:4141');
    response.setHeader('Cache-Control','no-store');
    if(url.pathname==='/') {
      const prelude=`(function(){var p=new URLSearchParams(location.search);var f=window.__startupFixture={case:p.get('case')||'normal',role:p.get('role')||'',calls:[],errors:[]};
        addEventListener('error',function(e){if(e.error)f.errors.push(e.error.name||'Error');});addEventListener('unhandledrejection',function(e){f.errors.push(e.reason&&e.reason.name||'Error');});
        var deny=function(){throw new DOMException('Fixture: access denied','SecurityError');};
        var worker={register:function(){return Promise.resolve({pushManager:{getSubscription:function(){return Promise.resolve(null);}}});}};
        Object.defineProperty(navigator,'serviceWorker',{configurable:true,get:f.case==='restricted'?deny:function(){return worker;}});
        if(f.case==='storage-denied'||f.case==='restricted'){Object.defineProperty(window,'localStorage',{configurable:true,get:deny});Object.defineProperty(window,'sessionStorage',{configurable:true,get:deny});}
        if(f.case==='restricted'){Object.defineProperty(navigator,'clearAppBadge',{configurable:true,get:deny});Object.defineProperty(navigator,'setAppBadge',{configurable:true,get:deny});window.matchMedia=deny;}
        if(f.case==='old-browser'){window.structuredClone=undefined;window.ResizeObserver=undefined;}
        if(f.case==='initial-password')f.role='CAS';
      }());`;
      response.setHeader('Content-Type','text/html; charset=utf-8');response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${guard}<script>${prelude}</script><link rel="stylesheet" href="/main.css"></head><body>${body}<aside id="fixture-result" style="position:fixed;bottom:0;left:0;right:0;z-index:50000;background:#102634;color:white;padding:8px;font:13px Arial" role="status">Test in corso…</aside><script src="/app.js"></script></body></html>`);return;
    }
    const referrer=request.headers.referer||'';
    if(url.pathname.endsWith('.js')&&url.pathname!=='/app.js'&&/case=chunk-(?:failure|retry)/.test(referrer)){
      const count=(attempts.get(referrer)||0)+1;attempts.set(referrer,count);
      if(referrer.includes('case=chunk-failure')||count===1){response.writeHead(503,{'Content-Type':'text/plain'});response.end('Fixture: interrupted chunk');return;}
    }
    const base=url.pathname.startsWith('/images/')?path.join(root,'public'):output;
    const file=path.resolve(base,'.'+url.pathname);
    if(!file.startsWith(base+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){response.writeHead(404);response.end();return;}
    response.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':file.endsWith('.jpg')?'image/jpeg':'application/octet-stream');
    fs.createReadStream(file).pipe(response);
  });
  server.listen(4141,'127.0.0.1',()=>console.log('Fixture isolata pronta: http://127.0.0.1:4141/'));
}));
