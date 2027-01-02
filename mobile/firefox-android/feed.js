// The bundled public verification key authenticates data only. No remote code.
(() => {
  'use strict';
  const endpoint='https://github.com/IcarusMoth/Zap/releases/download/zap-filters/Zap-web.json';
  const origins=['https://github.com','https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'];
  const limit=330000;
  const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const host=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const marker=/^[a-z0-9][a-z0-9-]{4,62}[a-z0-9]$/;
  function ordered(list,max,pattern) {
    return Array.isArray(list) && list.length>0 && list.length<=max && list.every((value,i)=>
      typeof value==='string' && value.length<=253 && pattern.test(value) && (!i || list[i-1]<value));
  }
  function current(feed,now=Date.now()/1000) {
    return typeof feed?.version==='string' && /^\d{10}$/.test(feed.version) &&
      now-feed.version>=-3600 && now-feed.version<=864000;
  }
  async function verify(bytes,pin,now) {
    if (bytes.byteLength>limit || pin.byteLength!==32) throw Error('Size');
    const envelope=JSON.parse(decoder.decode(bytes));
    const data=decode(envelope.Payload),signature=decode(envelope.Signature);
    const key=await crypto.subtle.importKey('raw',pin,'Ed25519',false,['verify']);
    if (data.length>245000 || signature.length!==64 ||
        !await crypto.subtle.verify('Ed25519',key,signature,data)) throw Error('Signature');
    const f=JSON.parse(decoder.decode(data));
    const feed={version:f.Version,hosts:f.Hosts,markers:f.Markers,notice:f.Notice};
    if (f.Schema!==1 || f.Repository!=='IcarusMoth/Zap' || f.Channel!=='web' ||
        !Number.isSafeInteger(f.Published) || String(f.Published)!==f.Version || !current(feed,now) ||
        !ordered(f.Hosts,8000,host) || !f.Hosts.every(ZapPolicy.learnableSite) ||
        !ordered(f.Markers,48,marker) || typeof f.Notice!=='string' || f.Notice.length<100 ||
        new TextEncoder().encode(f.Notice).length>4096) throw Error('Feed');
    return feed;
  }
  async function download() {
    const signal=AbortSignal.timeout(15000);
    const response=await fetch(endpoint,{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal});
    if (response.status!==200 || !origins.includes(new URL(response.url).origin) ||
        Number(response.headers.get('content-length'))>limit) throw Error('Response');
    const bytes=new Uint8Array(limit),reader=response.body.getReader();
    let size=0;
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      if (size+value.byteLength>limit) {
        await reader.cancel();
        throw Error('Size');
      }
      bytes.set(value,size);
      size+=value.byteLength;
    }
    const key=await fetch(browser.runtime.getURL('web-filter.pub'));
    return verify(bytes.subarray(0,size),await key.arrayBuffer());
  }
  globalThis.ZapFeed=Object.freeze({download,verify,current});
})();
