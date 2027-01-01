'use strict';
const $=id=>document.getElementById(id);
let files=[],roots=[],groups=[],source='',busy=false,stop=false,urls=[];
const size=n=>{const u=['B','KB','MB','GB'];let i=0;while(n>=1024&&i<3){n/=1024;i++}return n.toFixed(i?1:0)+' '+u[i]};
const say=t=>$('status').textContent=t;
const key=f=>f.path+'|'+f.file.size+'|'+f.file.lastModified;

// 폴더 핸들 방식과 일반 선택 방식은 섞지 않음 (같은 파일이 중복으로 잡혀 유일본이 삭제되는 것 방지)
function use(type){if(source&&source!==type)reset();source=type}
function reset(){files=[];roots=[];groups=[];source='';render();update()}
function update(){$('count').textContent=files.length?`${files.length}개 파일, ${size(files.reduce((s,f)=>s+f.file.size,0))}`:'선택한 파일이 없습니다.';$('scan').disabled=!files.length}
function invalidate(){groups=[];render();update();say('검사 시작을 누르세요.')}

async function walk(dir,path){
  for await(const h of dir.values()){
    if(h.kind==='directory')await walk(h,path+h.name+'/');
    else files.push({file:await h.getFile(),path:path+h.name,handle:h,parent:dir});
    say(`목록 읽는 중: ${files.length}개`);
  }
}
$('pickDir').hidden=!window.showDirectoryPicker;
$('pickDir').onclick=async()=>{
  let dir;try{dir=await showDirectoryPicker({mode:'readwrite'})}catch{return}
  use('handle');
  for(const r of roots)if(await r.resolve(dir)||await dir.resolve(r))return say('이미 추가한 폴더와 겹칩니다. 다른 폴더를 선택하세요.');
  lock(true);
  try{await walk(dir,dir.name+'/');roots.push(dir);invalidate()}
  catch(e){reset();say('폴더를 읽지 못했습니다: '+e.message)}
  lock(false);
};
for(const id of['dirInput','fileInput'])$(id).onchange=e=>{
  use('input');
  const seen=new Set(files.map(key));
  for(const file of e.target.files){const f={file,path:file.webkitRelativePath||file.name};if(!seen.has(key(f))){seen.add(key(f));files.push(f)}}
  e.target.value='';invalidate();
};
$('clear').onclick=()=>{reset();say('목록을 비웠습니다.')};

const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const sha=b=>crypto.subtle.digest('SHA-256',b);
// 큰 파일도 메모리를 적게 쓰도록 4MB씩 해시
async function hash(blob){
  const C=4<<20,parts=[];
  for(let i=0;i<blob.size;i+=C){if(stop)throw new Error('stop');parts.push(hex(await sha(await blob.slice(i,i+C).arrayBuffer())))}
  return hex(await sha(new TextEncoder().encode(parts.join(''))));
}
async function split(list,fn){
  const m=new Map();
  for(const f of list){
    if(stop)throw new Error('stop');
    let k;try{k=await fn(f)}catch(e){if(stop)throw e;f.failed=true;continue}
    m.has(k)?m.get(k).push(f):m.set(k,[f]);
  }
  return[...m.values()].filter(g=>g.length>1);
}
function lock(v){busy=v;document.querySelectorAll('aside button,aside input,aside select,#tools button,#tools select').forEach(e=>e.disabled=v&&e.id!=='stop');if(!v){update();mark()}}

$('scan').onclick=async()=>{
  const mode=$('mode').value;
  if(mode==='content'&&!window.crypto?.subtle)return say('내용 비교는 https 주소나 localhost에서 열어야 합니다.');
  const exts=$('ext').value.toLowerCase().split(/[\s,.]+/).filter(Boolean),min=(+$('min').value||0)*1024;
  const list=files.filter(f=>{f.failed=f.sel=false;return f.file.size>=min&&(!exts.length||exts.includes(f.file.name.split('.').pop().toLowerCase()))});
  groups=[];render();stop=false;lock(true);$('stop').hidden=false;$('bar').hidden=false;$('bar').removeAttribute('value');
  try{
    const name=f=>f.file.name.normalize().toLowerCase();
    if(mode!=='content')groups=await split(list,f=>mode==='name'?name(f):name(f)+'|'+f.file.size);
    else{
      const same=await split(list,f=>f.file.size),total=same.reduce((s,g)=>s+g.length,0);let n=0;
      for(const g of same)for(const q of await split(g,async f=>{say(`비교 중: ${++n} / ${total}`);$('bar').value=n/total;return hex(await sha(await f.file.slice(0,65536).arrayBuffer()))}))
        groups.push(...await split(q,f=>{say('전체 내용 확인 중: '+f.path);return hash(f.file)}));
    }
    groups.sort((a,b)=>b[0].file.size*(b.length-1)-a[0].file.size*(a.length-1));
    const extra=groups.reduce((s,g)=>s+g.slice(1).reduce((t,f)=>t+f.file.size,0),0),bad=list.filter(f=>f.failed).length;
    say((groups.length?`중복 ${groups.length}묶음, 정리하면 ${size(extra)} 확보`:'중복 파일이 없습니다.')+(bad?` (읽지 못한 파일 ${bad}개)`:'')+(mode!=='content'&&groups.length?' · 내용은 비교하지 않았으니 삭제 전에 확인하세요.':''));
  }catch(e){say(e.message==='stop'?'검사를 중지했습니다.':'검사 오류: '+e.message)}
  $('stop').hidden=$('bar').hidden=true;render();lock(false);
};
$('stop').onclick=()=>stop=true;

function el(tag,text,cls){const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e}
function render(){
  urls.forEach(URL.revokeObjectURL);urls=[];
  const q=$('search').value.toLowerCase(),box=$('results');box.textContent='';$('confirm').hidden=true;
  const shown=groups.filter(g=>g.some(f=>f.path.toLowerCase().includes(q)));
  for(const g of shown.slice(0,200)){
    const card=el('div','','group');card.append(el('h2',`${g[0].file.name} — ${g.length}개, 각 ${size(g[0].file.size)}`));
    for(const f of g){
      const row=el('label','','row'+(f.sel?' on':'')),c=el('input');c.type='checkbox';c.checked=f.sel;
      c.disabled=busy;
      c.onchange=()=>{if(c.checked&&g.filter(x=>!x.sel).length<2){c.checked=false;return say('묶음마다 파일 하나는 남겨야 합니다.')}f.sel=c.checked;row.classList.toggle('on',f.sel);$('confirm').hidden=true;mark()};
      row.append(c);
      if(f.file.type.startsWith('image/')){const i=el('img');i.loading='lazy';i.alt='';i.src=URL.createObjectURL(f.file);urls.push(i.src);row.append(i)}
      const d=el('div',f.path);d.append(el('small',`${size(f.file.size)}, ${new Date(f.file.lastModified).toLocaleString('ko-KR')}`));row.append(d);card.append(row);
    }
    box.append(card);
  }
  if(shown.length>200)box.append(el('p','처음 200묶음만 표시합니다. 검색으로 좁혀 보세요. 자동 선택은 전체에 적용됩니다.'));
  $('tools').hidden=!groups.length;mark();
}
const selected=()=>groups.flat().filter(f=>f.sel);
function mark(){const s=selected();$('del').hidden=source!=='handle';$('del').disabled=busy||!s.length;$('del').textContent=s.length?`선택 삭제 (${s.length})`:'선택 삭제'}
$('search').oninput=render;
$('rule').onchange=e=>{
  const r=e.target.value;if(!r)return;
  for(const g of groups){
    const keep=[...g].sort((a,b)=>r==='new'?b.file.lastModified-a.file.lastModified:r==='old'?a.file.lastModified-b.file.lastModified:a.path.length-b.path.length)[0];
    g.forEach(f=>f.sel=r!=='none'&&f!==keep);
  }
  e.target.value='';render();
};
$('csv').onclick=()=>{
  const cell=v=>'"'+String(v).replace(/^[=+\-@]/,"'$&").replace(/"/g,'""')+'"';
  const rows=[['묶음','삭제 선택','경로','바이트']];
  groups.forEach((g,i)=>g.forEach(f=>rows.push([i+1,f.sel?'Y':'',f.path,f.file.size])));
  const a=el('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv'}));
  a.download='duplicates.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
};
$('del').onclick=()=>{$('confirmText').textContent=`${selected().length}개 파일을 삭제합니다. 휴지통을 거치지 않아 복구할 수 없습니다.`;$('confirm').hidden=false;$('confirm').scrollIntoView({block:'center'})};
$('no').onclick=()=>$('confirm').hidden=true;
const unchanged=async f=>{const n=await f.handle.getFile();return n.size===f.file.size&&n.lastModified===f.file.lastModified};
$('yes').onclick=async()=>{
  $('confirm').hidden=true;lock(true);let ok=0,fail=0;
  for(const g of groups){
    let keeper=false;for(const f of g.filter(x=>!x.sel))try{if(await unchanged(f)){keeper=true;break}}catch{}
    for(const f of g.filter(x=>x.sel)){
      try{if(!keeper||!await unchanged(f))throw 0;await f.parent.removeEntry(f.handle.name);files=files.filter(x=>x!==f);g.splice(g.indexOf(f),1);ok++}
      catch{f.sel=false;fail++}
    }
  }
  groups=groups.filter(g=>g.length>1);lock(false);render();say(`${ok}개 삭제`+(fail?`, ${fail}개는 변경됐거나 권한이 없어 남겨 두었습니다.`:'했습니다.'));
};
