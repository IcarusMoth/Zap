import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/youtube-response.js',import.meta.url),'utf8');
const site = 'https://www.youtube.com';
const player = site + '/youtubei/v1/player?fixture=1';
const content = {
  videoDetails:{videoId:'sample'}, playabilityStatus:{status:'LOGIN_REQUIRED', reason:'Private'},
  streamingData:{formats:[{url:'https://media.example/test'}]}, captions:{data:1},
  recommendations:[{adSlots:[1]}]
};
const ads = {adSlots:[{}],adPlacements:[{}],playerAds:[{}]};
const payload = {...content,...ads};
const raw = JSON.stringify(payload);

function page(url=site, window={}) {
  // Use native Body readers without touching the Node process's prototypes.
  class Reply extends Response {
    constructor(url, body=raw) {
      super(body);
      Object.defineProperty(this,'url',{value:url});
    }
    json() { return super.json(); }
    text() { return super.text(); }
  }
  class XHR {
    constructor(responseURL, value, responseType='text', readyState=4) {
      Object.assign(this,{responseURL,value,responseType,readyState});
    }
    get response() { return this.value; }
    get responseText() {
      if (this.responseType !== 'text') throw new DOMException('Not text','InvalidStateError');
      return this.value;
    }
  }
  const json = {parse:JSON.parse, stringify:JSON.stringify};
  const location = new URL(url), document = new EventTarget();
  vm.runInNewContext(source,{window,location,document,CustomEvent,URL,JSON:json,
    Response:Reply, XMLHttpRequest:XHR});
  return {window,location,document,parse:json.parse,Reply,XHR};
}

for (const url of ['http://www.youtube.com', site+'.example', 'https://notyoutube.com',
                   'https://youtubei.googleapis.com','https://youtube-nocookie.org']) {
  const p = page(url);
  assert.equal(p.parse,JSON.parse);
  assert(!('ytInitialPlayerResponse' in p.window));
  assert.deepEqual(await new p.Reply(player).json(),payload);
}

const {window,parse,Reply,XHR} = page();
for (const [initial, expected] of [[JSON.parse(raw),content],[{...ads},{}]]) {
  window.ytInitialPlayerResponse = initial;
  assert.equal(window.ytInitialPlayerResponse,initial);
  assert.deepEqual(initial,expected);
}
const ordinary = {...ads,rows:[JSON.parse(raw)],text:'playerAds'};
const untouched = JSON.stringify(ordinary);
window.ytInitialData = ordinary;
assert.equal(JSON.stringify(ordinary),untouched);
assert.deepEqual(parse(untouched),ordinary);
assert.deepEqual(parse(raw),content);
assert.deepEqual(parse(raw, (k,v)=>k==='videoId' ? 'changed' : v),
  {...payload,videoDetails:{videoId:'changed'}});
assert.throws(()=>parse(raw,()=>{throw Error('reviver');}),/reviver/);
assert.throws(()=>parse('{"adSlots":'),SyntaxError);
assert.deepEqual(parse('[null,false,{"adSlots":[]}]'),[null,false,{adSlots:[]}]);
const wrapped = value=>[
  {playerResponse:value}, {raw_player_response:value}, {reelWatchEndpoint:{playerResponse:value}},
  {config:{args:{raw_player_response:value}}}, {args:{raw_player_response:value}},
  {response:{playerResponse:value}}, {watchEndpoint:{unserializedPrefetchData:{playerResponse:value}}},
  {endpoint:{watchEndpoint:{unserializedPrefetchData:{playerResponse:value}}}}
];
assert.deepEqual(parse(JSON.stringify(wrapped(payload))),wrapped(content));
const large='x'.repeat(8500);
assert.deepEqual(parse(JSON.stringify({large,...payload})),{large,...content});
assert.deepEqual(parse(JSON.stringify({large,comments:[payload]})),{large,comments:[payload]});

// Existing descriptors, read-only objects and page getters must survive.
const locked = {...payload};
Object.defineProperty(locked,'adSlots',{configurable:false});
const existing = Object.defineProperty({},'ytInitialPlayerResponse',{value:locked});
page(site,existing);
assert.equal(existing.ytInitialPlayerResponse,locked);
assert.deepEqual(locked,{...content,adSlots:ads.adSlots});
assert.equal(Object.getOwnPropertyDescriptor(existing,'ytInitialPlayerResponse').configurable,false);
window.ytInitialPlayerResponse = Object.freeze({...payload});
assert.deepEqual(window.ytInitialPlayerResponse,payload);
let reads = 0;
const guarded = {get adSlots(){reads++;}, get playerResponse(){reads++;}, get endpoint(){reads++;},
  adPlacements:false,playerAds:'label'};
window.ytInitialPlayerResponse = guarded;
const rows = [null,{playerResponse:JSON.parse(raw)}];
Object.defineProperty(rows,'0',{get(){reads++;}});
window.ytInitialData = rows;
assert.equal(reads,0);
assert.deepEqual(rows[1].playerResponse,content);
assert.equal(guarded.adPlacements,false);
assert.equal(guarded.playerAds,'label');
assert('adSlots' in guarded);

for (const url of [site+'/youtubei/v1/player_other',site+'/account',site+'/watch/history',
                   'https://www.youtube.com.example/watch','http://www.youtube.com/watch','']) {
  assert.deepEqual(await new Reply(url).json(),payload);
  assert.equal(await new Reply(url).text(),raw);
  assert.equal(new XHR(url,raw).responseText,raw);
}
const prefix = ")]}'\r\n ";
for (const url of [player,site+'/watch?v=x','https://youtubei.googleapis.com/youtubei/v1/player',
                   'https://www.youtube-nocookie.com/youtubei/v1/next/']) {
  const reply = new Reply(url);
  assert.deepEqual(await reply.json(),content);
  assert.equal(reply.bodyUsed,true);
  await assert.rejects(reply.text(),TypeError);
  assert.equal(await new Reply(url,prefix+raw).text(),prefix+JSON.stringify(content));
}
for (const text of ['{"adSlots":', '  { "adSlots": null } ', '<html>"playerAds":[]</html>']) {
  assert.equal(await new Reply(player,text).text(),text);
}
await assert.rejects(new Reply(player,'{').json(),SyntaxError);
const abort = new DOMException('Cancelled','AbortError');
const failed = new Reply(player,new ReadableStream({start(controller){controller.error(abort);}}));
await assert.rejects(failed.text(),error=>error===abort);
const xhr = new XHR(player,raw,'text',3);
assert.equal(xhr.responseText,raw);
xhr.readyState = 4;
assert.equal(xhr.responseText,JSON.stringify(content));
assert.equal(xhr.response,xhr.responseText);
const asJSON = new XHR(player,{...payload},'json');
assert.equal(asJSON.response,asJSON.value);
assert.deepEqual(asJSON.response,content);
assert.throws(()=>asJSON.responseText,{name:'InvalidStateError'});
console.log('PASS YouTube bootstrap, JSON revivers, restricted playback, getter safety, response scope and XHR');

// Main-world chapter metadata crosses to the isolated player only as a
// string on a synchronous, video-specific request.
const id = 'chapter-001', other = 'chapter-002';
const watch = page(site+'/watch?v='+id);
const replies = [];
watch.document.addEventListener('zap-chapter-list',e=>replies.push(e.detail));
function request(detail=id) {
  assert.equal(replies.length,0);
  watch.document.dispatchEvent(new CustomEvent('zap-read-chapters',{detail}));
  if (!replies.length) return;
  assert.equal(replies.length,1);
  const message = replies.pop();
  assert.equal(typeof message,'string');
  return JSON.parse(message);
}
const chapterList = [
  {chapterRenderer:{timeRangeStartMillis:0,title:{simpleText:'Intro'}}},
  {chapterRenderer:{timeRangeStartMillis:'14250',title:{runs:[{text:'Ad '},{text:'break'}]}}},
  {chapterRenderer:{timeRangeStartMillis:30000,title:{content:'The topic'}}}
];
function metadata(videoId,chapters=chapterList,key='DESCRIPTION_CHAPTERS') {
  const playerBar = {multiMarkersPlayerBarRenderer:{markersMap:[
    {key:'AUTO_CHAPTERS',value:{get chapters(){reads++;}}},
    {key,value:{chapters}}
  ]}};
  return {
    currentVideoEndpoint:{watchEndpoint:{videoId}},
    playerOverlays:{playerOverlayRenderer:{decoratedPlayerBarRenderer:{decoratedPlayerBarRenderer:{playerBar}}}},
    get recommendations(){reads++;}
  };
}
const expected = {id,chapters:[[0,'Intro'],[14.25,'Ad break'],[30,'The topic']]};
watch.window.ytInitialData = metadata(id);
assert.deepEqual(request(),expected);
for (const incorrect of [other,{},'123','chapter-00!']) assert.equal(request(incorrect),undefined);
watch.location.pathname = '/feed';
assert.equal(request(),undefined);
watch.location.pathname = '/watch';
watch.window.ytInitialData = metadata(other);
assert.equal(request(),undefined);
watch.window.ytInitialData = Object.assign(metadata(id),{videoDetails:{videoId:other}});
assert.equal(request(),undefined);
watch.window.ytInitialData = metadata(id,chapterList,'AUTO_CHAPTERS');
assert.equal(request(),undefined);
for (const bad of [
  [chapterList[0],{get chapterRenderer(){reads++;}},chapterList[2]],
  [chapterList[0],chapterList[2],chapterList[1]],
  [chapterList[0],chapterList[1],{chapterRenderer:{timeRangeStartMillis:20000,title:'x'.repeat(161)}}],
  Array.from({length:201},(_,i)=>({chapterRenderer:{timeRangeStartMillis:i*1000,title:'Test'}}))
]) {
  watch.window.ytInitialData = metadata(id,bad);
  assert.equal(request(),undefined);
}
// Pair untagged initial chapters with the initial player only before navigation.
watch.window.ytInitialPlayerResponse = {videoDetails:{videoId:id}};
watch.window.ytInitialData = metadata(undefined);
assert.deepEqual(request(),expected);
watch.document.dispatchEvent(new Event('yt-navigate-start'));
watch.location.search = '?v='+other;
watch.window.ytInitialPlayerResponse = {videoDetails:{videoId:other}};
assert.equal(request(other),undefined);
const flexy = {__data:{data:metadata(id)}, get data(){reads++;}};
const app = {__data:{data:{}}};
watch.document.querySelector = selector=>selector==='ytd-app' ? app : flexy;
assert.equal(request(other),undefined);
flexy.__data.data = metadata(other);
assert.deepEqual(request(other),{...expected,id:other});
flexy.__data.data = null;
Object.defineProperty(watch.window,'ytInitialData',{get(){reads++;}});
const contents = [0,15,30].map((startTimeSeconds,i)=>({macroMarkersListItemRenderer:{
  onTap:{watchEndpoint:{videoId:other,startTimeSeconds}},title:{simpleText:expected.chapters[i][1]}
}}));
const panel = {panelIdentifier:'engagement-panel-macro-markers-description-chapters',
  content:{macroMarkersListRenderer:{contents}}};
app.__data.data.response = {currentVideoEndpoint:{watchEndpoint:{videoId:other}},
  engagementPanels:[{engagementPanelSectionListRenderer:panel}]};
assert.deepEqual(request(other),{id:other,chapters:[[0,'Intro'],[15,'Ad break'],[30,'The topic']]});
panel.panelIdentifier = 'engagement-panel-macro-markers-auto-chapters';
assert.equal(request(other),undefined);
panel.panelIdentifier = 'engagement-panel-macro-markers-description-chapters';
contents[0].macroMarkersListItemRenderer.onTap.watchEndpoint.videoId = id;
assert.equal(request(other),undefined);
assert.equal(reads,0);
console.log('PASS explicit creator chapters, video binding, SPA navigation, stale data, unsafe titles and automated chapter exclusion');
