// Single contact, project-scoped threads, local-only file storage.
const normalize=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
const suggestions=[...departments.map(d=>({i:d.i,name:d.tag,label:d.name})),...departments.map(d=>({i:d.i,name:d.agent,label:d.role,person:true}))]
let mentionIndex=0,matched=[],matchAt,expanded=false,recording,storage,mediaEpoch=0
const fileCache=new Map()
function bucket(){return new Promise((resolve,reject)=>{
 if(storage)return resolve(storage)
 const req=indexedDB.open('vultor-attachments',1)
 req.onupgradeneeded=()=>req.result.createObjectStore('files')
 req.onsuccess=()=>resolve(storage=req.result);req.onerror=reject
})}
async function fileOp(op,id,file){
 const b=await bucket()
 return new Promise((resolve,reject)=>{let tx=b.transaction('files',op==='get'?'readonly':'readwrite'),store=tx.objectStore('files'),r=op==='put'?store.put(file,id):store[op](id)
 tx.oncomplete=()=>resolve(r.result);tx.onabort=tx.onerror=reject})
}
function draft(){
 p.drafts??={}
 return p.drafts[p.active]??={text:'',files:[]}
}
function forgetFile(f){fileOp('delete',f.id).catch(()=>{});URL.revokeObjectURL(fileCache.get(f.id));fileCache.delete(f.id)}
function clearProjectFiles(){[...p.messages,...Object.values(p.drafts||{})].forEach(m=>m.files?.forEach(forgetFile))}
async function attach(list){
 const d=draft()
 for(let file of Array.from(list)){
 if(file.size>50*1024*1024){toast('O limite desta prévia é 50 MB por arquivo.');continue}
 const f={id:uid(),name:file.name,size:file.size,type:file.type}
 d.files.push(f);fileCache.set(f.id,URL.createObjectURL(file))
 try{await fileOp('put',f.id,file)}catch{toast('Anexo disponível somente durante esta sessão.')}
 }
 save();syncAttachments()
}
function attachmentHTML(files,edit=false){
 if(!files?.length)return ''
 return '<div class="attachments">'+files.map((f,i)=>`<div class="attached"><span class="filePreview" data-id="${esc(f.id)}" data-type="${esc(f.type)}"></span><a data-file="${esc(f.id)}" download="${esc(f.name)}" title="${esc(f.name)}"><b class="ellipsis">${esc(f.name)}</b><small>${Math.ceil(f.size/1024)} KB</small></a>${edit?icon('close','Remover anexo','removeAttachment('+i+')'):''}</div>`).join('')+'</div>'
}
function hydrateFiles(){
 document.querySelectorAll('.filePreview:empty').forEach(async el=>{
 const {id,type}=el.dataset
 if(!fileCache.has(id)){
 try{const file=await fileOp('get',id);if(file&&!fileCache.has(id))fileCache.set(id,URL.createObjectURL(file))}catch{}
 }
 const link=fileCache.get(id)
 if(!link){el.nextElementSibling.querySelector('small').textContent='Arquivo indisponível';return}
 el.nextElementSibling.href=link
 if(type.startsWith('audio/')){const a=document.createElement('audio');a.controls=true;a.src=link;el.replaceChildren(a)}
 else if(/^image\/(png|jpeg|gif|webp|avif)$/.test(type)){let pic=new Image();pic.src=link;pic.alt='Prévia';el.replaceChildren(pic)}
 else el.innerHTML=ic('clip')
 })
}
function syncAttachments(){if(!$('attached'))return;$('attached').innerHTML=attachmentHTML(draft().files,true);hydrateFiles();resizeBox()}
function removeAttachment(i){forgetFile(draft().files.splice(i,1)[0]);save();syncAttachments()}
function addMessage(msg,t,files=[],mine=false){p.messages.push({msg,task:t?.id,thread:t?.thread??p.active,files,mine,time:new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})});save()}
function reportMove(t){
 const text=t.asset===1&&p.bad?'QA bloqueou a candidata de '+t.name+'.':stages[t.stage]+' · '+t.name+(t.v?' · '+version(t):'')
 if(t.asset===1)p.audit.unshift(text)
 addMessage(text,t)
}
function taskContext(t){return '<div class="info">Gestor · '+(t.team||[t.agent]).map(x=>departments[x].name).join(' · ')+'</div>'+attachmentHTML(t.files)}
function bottomChat(){requestAnimationFrame(()=>window.scrollTo(0,document.body.scrollHeight))}
function switchSubject(n){cancelVoice();p.active=n;save();go(11)}
function thread(){
 const msgs=p.messages.filter(x=>x.thread===p.active)
 const history=msgs.map(m=>{
 const t=m.task&&p.tasks.find(t=>t.id===m.task)
 return `<article class="message ${m.mine?'mine':''}">${m.mine?'':manager}<div class="grow"><div class="row"><b>${m.mine?'Você':'Gestor'}</b><small>${m.time||''}</small></div><p class="notes">${esc(m.msg)}</p>${attachmentHTML(m.files)}
 ${t&&!m.mine?option(t.name,(t.team||[t.agent]).map(a=>departments[a].name).join(' · ')+' · '+stages[t.stage],'inspect('+idx(t)+')',t.asset!=null?'<img src="'+img(t.asset)+'" alt="">':bot(t.agent)):''}</div></article>`
 }).join('')
 return `<section class="conversation"><div class="between subject">${button('<span class="ellipsis">'+esc(p.threads[p.active])+'</span>'+ic('down'),'subjects()','chat','ghost')}${button('Novo assunto','beginThread()','plus','btn')}</div>
 <div class="intro">${manager}<h2>Gestor de ${names[pid]}</h2><p>${providers[p.ai]} · Simulação local</p></div>
 ${history||'<div class="empty">Descreva o resultado que você quer ou anexe uma referência.</div>'}
 <div class="prompts">${button('Testar redução de 10%','exampleOrder()','','btn')}${button('Resumir bloqueios','quick(0)','','btn')}${button('Revisar o asset','quick(1)','','btn')}</div></section>`
}
function subjects(){dialog('Assuntos do projeto','<div class="stack">'+p.threads.map((s,i)=>option(s,p.messages.filter(m=>m.thread===i).length+' mensagens','switchSubject('+i+')',ic('chat'),i===p.active)).join('')+'</div>')}
function beginThread(){dialog('Novo assunto','<label>Nome do assunto<input id="subjectName" maxlength="70" placeholder="Ex. Movimento do personagem"></label>'+end(button('Abrir conversa','createThread()','chat','primary')));$('subjectName').focus()}
function createThread(){const n=$('subjectName').value.trim();if(!n)return $('subjectName').focus();p.threads.push(n);switchSubject(p.threads.length-1)}
function exampleOrder(){insertText('@Modelagem @QA Reduzir o '+(pid?'broche':'estilingue')+' em 10% e preservar o ponto de apoio.')}
function quick(i){insertText(i?'@QA Revise o encaixe de '+target()+'.':'O que está bloqueado?')}
function insertText(s){const el=$('prompt');el.focus();el.setRangeText((el.value&&!el.value.endsWith(' ')?' ':'')+s,el.selectionStart,el.selectionEnd,'end');changed()}
function newTask(task='',agent,steps){
 closeModal();menu(false);go(11)
 const d=draft()
 d.mode='pedido';d.steps=steps||null;d.target=null
 if(agent!=null||task)d.text+=(d.text?' ':'')+(agent!=null?'@'+agents[agent]+' ':'')+task
 save();drawComposer();$('prompt').focus()
}
function produceSample(goal){
 const w=refTask()
 if(blocked())return toast('Ative Atlas, Vega e Blender para continuar.')
 delete w.planned
 w.v++;w.stage=2;w.ai=p.ai;w.desc='Ajustar a escala para '+goal+'% do tamanho original. Preservar o ponto de apoio, os materiais e a câmera.'
 p.goal=goal;p.scale=goal;p.bad=false
 p.audit.unshift(version(w)+' · Escala '+goal+'% · QA aprovado')
 addMessage('Atlas preparou a candidata '+version(w)+' com '+goal+'% do tamanho original. Vega conferiu o encaixe. Compare as versões para decidir.',w)
}
function followUp(i,fix=false){
 let t=p.tasks[i];closeModal()
 if(t.thread!=null&&t.thread!==p.active){cancelVoice();p.active=t.thread}
 let d=draft();d.target=t.id;d.mode=fix?'ajuste':'comentário';d.steps=null
 save();go(11);$('prompt').focus()
}
function feedback(i){followUp(i,true)}
function clearContext(){Object.assign(draft(),{mode:null,target:null,steps:null});save();drawComposer();$('prompt').focus()}
function drawComposer(){
 const d=draft(),t=p.tasks.find(t=>t.id===d.target)
 $('composer').innerHTML=`<div class="composeBox" id="composeBox">
 <div id="mentions" hidden></div>
 <div class="composeTop">${button('Gestor','go(11)','spark','toManager')}${d.mode?'<span class="context">'+esc(t?(d.mode==='ajuste'?'Ajustes · ':'')+t.name:'Novo pedido')+icon('close','Limpar contexto','clearContext()')+'</span>':''}<span class="grow"></span>${icon('expand','Expandir ou recolher','expandBox()')}</div>
 <div id="attached"></div>
 <textarea id="prompt" rows="1" aria-label="Mensagem para o gestor" placeholder="${t?'Escreva suas orientações para o gestor…':'Fale com o gestor ou use @ para mencionar…'}" oninput="changed()" onkeydown="keys(event)" onclick="suggest()">${esc(d.text)}</textarea>
 <div class="composeBar"><input hidden type="file" multiple id="picker" onchange="attach(this.files);this.value=''"><input hidden type="file" id="soundPicker" accept="audio/*" capture="user" onchange="attach(this.files);this.value=''">
 ${icon('plus','Anexar arquivos',"$('picker').click()")}${icon('at','Mencionar departamento ou especialista',"insertText('@')")}<span class="grow"></span>
 ${button(providers[p.ai]+ic('down'),'chooseAI()','','ghost provider','IA do gestor')}<span id="voice"></span>${button('','submitMessage()','send','submit','Enviar ao gestor')}</div></div>`
 $('composeBox').ondragover=e=>{e.preventDefault()}
 $('composeBox').ondrop=e=>{if(e.dataTransfer.files.length){e.preventDefault();attach(e.dataTransfer.files)}}
 $('prompt').onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();attach(e.clipboardData.files)}}
 showVoice();syncAttachments();resizeBox()
}
function expandBox(){expanded=!expanded;document.body.classList.toggle('expanded',expanded);resizeBox();$('prompt').focus()}
function collapseComposer(){expanded=false;document.body.classList.remove('expanded');hideSuggestions()}
function resizeBox(){
 const e=$('prompt');if(!e)return
 e.style.height='auto';e.style.height=expanded?'46dvh':Math.min(innerHeight*.23,e.scrollHeight+3)+'px'
 document.querySelector('.submit').disabled=!!recording||!(e.value.trim()||draft().files.length)
 if(!expanded)document.documentElement.style.setProperty('--foot',($('composeBox').offsetHeight+23)+'px')
}
function changed(){draft().text=$('prompt').value;save();resizeBox();suggest()}
function hideSuggestions(){if($('mentions'))$('mentions').hidden=true;matchAt=null;matched=[]}
function suggest(){
 const e=$('prompt'),m=e.value.slice(0,e.selectionStart).match(/(?:^|\s)@([^\s@]*)$/)
 if(!m)return hideSuggestions()
 matchAt=e.selectionStart-m[1].length-1
 const q=normalize(m[1]);matched=suggestions.filter(a=>normalize(a.name+' '+a.label).includes(q))
 if(!q)matched=departments.flatMap(d=>[suggestions[d.i],suggestions[d.i+departments.length]])
 mentionIndex=0;drawSuggestions()
}
function drawSuggestions(){
 const wrap=$('mentions');wrap.hidden=false
 wrap.innerHTML='<div class="hint">Mencionar ao gestor</div>'+(matched.map((a,j)=>button((a.person?bot(a.i):deptMark(a.i))+'<span class="grow">@'+a.name+'</span><small>'+(a.person?a.label:'Departamento')+'</small>','chooseMention('+j+')','',j===mentionIndex?'pick highlight':'pick')).join('')||'<div class="hint">Nenhum nome encontrado</div>')
 wrap.querySelector('.highlight')?.scrollIntoView({block:'nearest'})
}
function chooseMention(i){
 const e=$('prompt'),pos=e.selectionStart
 e.setRangeText('@'+matched[i].name+' ',matchAt,pos,'end');hideSuggestions();e.focus();changed()
}
function keys(event){
 if(event.isComposing)return
 const k=event.key
 if(k==='Escape'){if(!$('mentions').hidden)hideSuggestions();else if(expanded)expandBox();return}
 if(!prepareKeys(k,event)&&k==='Enter'&&!event.shiftKey&&!matchMedia('(pointer:coarse)').matches){event.preventDefault();submitMessage()}
}
function prepareKeys(k,e){
 if($('mentions').hidden||!matched.length)return false
 if(k==='ArrowDown'||k==='ArrowUp'){e.preventDefault();mentionIndex=(mentionIndex+(k==='ArrowDown'?1:-1)+matched.length)%matched.length;drawSuggestions();return true}
 if(k==='Enter'||k==='Tab'){e.preventDefault();chooseMention(mentionIndex);return true}
 return false
}
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#mentions,#prompt'))hideSuggestions()})
function submitMessage(){
 if(recording)return
 const d=draft(),txt=d.text.trim(),q=normalize(txt),files=d.files
 if(!txt&&!files.length)return
 let tags=Array.from(q.matchAll(/(?:^|\s)@([a-z0-9]+)/g),m=>m[1])
 let team=[...new Set(tags.map(tag=>suggestions.find(a=>normalize(a.name)===tag)?.i))]
 if(team.includes(undefined)){toast('Menção desconhecida. Escolha um nome na lista de @.');return}
 const relatedTask=p.tasks.find(t=>t.id===d.target)
 const scaleOrder=q.match(/(\d{1,3})\s*%/)
 const change=scaleOrder&&(q.includes(pid?'broche':'estilingue')||relatedTask?.asset===1)&&!q.endsWith('?')&&/(reduz|diminu|aument|escal|ajust)/.test(q)
 const requested=change?(/(reduz|diminu)/.test(q)?100-Number(scaleOrder[1]):/aument/.test(q)?100+Number(scaleOrder[1]):Number(scaleOrder[1])):null
 addMessage(txt,relatedTask,files,true)
 let w
 if(change&&requested>=60&&requested<=115){
 w=refTask();w.thread=p.active;w.note=txt;w.files=[...(w.files||[]),...files];w.team=Array.from(new Set([0,4,...team]))
 if(p.mode===0||blocked()){w.planned=requested;addMessage('Preparei a alteração para '+requested+'% da escala original. Confirme o plano na ficha da peça com a equipe ativa.',w)}
 else produceSample(requested)
 }else if(d.mode==='ajuste'&&relatedTask){
 w=relatedTask;w.note=txt||'Ver anexo';w.stage=1;w.files=[...(w.files||[]),...files];w.team=Array.from(new Set([w.agent,...team]))
 addMessage('Devolvi '+w.name+' para ajustes. A versão anterior continua disponível até a próxima revisão.',w)
 }else if(relatedTask){
 addMessage('Registrei seu comentário sobre '+relatedTask.name+'. A etapa atual é “'+stages[relatedTask.stage]+'”.',relatedTask)
 }else if(!d.mode&&(/\?$/.test(q)||/^(como|qual|o que|resum|status|por que)/.test(q))){
 const state=p.bad?'O QA encontrou uma falha de encaixe.':p.block?areaState(3)[2]+'. A animação está bloqueada.':'Não há pendências de animação.'
 addMessage(state+' Há '+pending().length+' entregas para você revisar. '+target()+' está em '+stages[refTask().stage].toLowerCase()+'.',refTask())
 }else{
 if(!team.length)team=[/anim|corrida|joelho|rig/.test(q)?3:/program|bug|codigo/.test(q)?2:/arte|paleta|conceito/.test(q)?1:/test|validar/.test(q)?4:0]
 let agent=team[0],name=txt.replace(/@\S+\s*/g,'').trim()||files[0]?.name||'Pedido para '+departments[agent].name
 const blockedTeam=team.some(i=>!p.enabled[i])||team.includes(0)&&!p.connected[0]
 w={id:uid(),name:name.length>70?name.slice(0,68)+'…':name,desc:txt||name,files,agent,team,stage:p.mode===0||blockedTeam?0:1,thread:p.active,steps:d.steps,ai:p.ai}
 p.tasks.unshift(w)
 addMessage((w.stage?'Distribuí o pedido para ':'Deixei o pedido na fila de ')+team.map(i=>departments[i].name).join(' e ')+'. '+(blockedTeam?'A equipe ou a ferramenta está indisponível.':w.stage?'Você poderá revisar a entrega antes de aprovar.':'Confirme o início na ficha da tarefa.')+(files.length?' Os anexos estão salvos como referência local nesta demonstração.':''),w)
 }
 if(w)log('Gestor · '+w.name,'chat')
 delete p.drafts[p.active];save();go(11)
}
function showVoice(){
 if(!$('voice'))return
 $('voice').innerHTML=recording?'<span class="row recording"><span id="duration">0:00</span>'+icon('close','Cancelar gravação','cancelVoice()')+icon('stop','Parar e anexar','finishVoice()')+'</span>':icon('mic','Gravar áudio','startVoice()')
}
function closeTracks(stream){stream?.getTracks().forEach(t=>t.stop())}
async function startVoice(){
 if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)return $('soundPicker').click()
 const e=++mediaEpoch
 let stream
 try{
 stream=await navigator.mediaDevices.getUserMedia({audio:true})
 if(e!==mediaEpoch){closeTracks(stream);return}
 const rec=new MediaRecorder(stream),chunks=[],start=Date.now()
 recording={rec,stream}
 rec.ondataavailable=x=>{if(x.data.size)chunks.push(x.data)}
 rec.onstop=()=>{closeTracks(stream);if(e!==mediaEpoch||!chunks.length)return;const type=rec.mimeType||'audio/webm';attach([new File(chunks,'Voz-'+start+(type.includes('mp4')?'.m4a':type.includes('ogg')?'.ogg':'.webm'),{type})])}
 rec.onerror=()=>{cancelVoice();toast('Gravação interrompida. Tente anexar um áudio.')}
 rec.start();showVoice();resizeBox()
 recording.timer=setInterval(()=>{const n=Math.floor((Date.now()-start)/1000);if($('duration'))$('duration').textContent=Math.floor(n/60)+':'+String(n%60).padStart(2,'0');if(n>=300)finishVoice()},500)
 }catch{closeTracks(stream);recording=null;showVoice();resizeBox();dialog('Microfone indisponível','<p>Verifique a permissão do navegador ou selecione uma gravação do dispositivo.</p>'+end(button('Anexar áudio',"closeModal();$('soundPicker').click()",'clip','primary')))}
}
function finishVoice(){if(!recording)return;clearInterval(recording.timer);if(recording.rec.state!=='inactive')recording.rec.stop();closeTracks(recording.stream);recording=null;showVoice();resizeBox()}
function cancelVoice(){mediaEpoch++;finishVoice()}
window.addEventListener('pagehide',cancelVoice)
window.addEventListener('resize',resizeBox)
const startView=document.body.dataset.start
if(startView){
 if(startView.startsWith('area-')){dept=Number(startView.slice(5));page=13}
 else if(startView==='mvp')mapView=1
 else if(startView==='compare')requestAnimationFrame(()=>compareAsset())
 else page=Number(startView)
}
render()

function confirmSample(){
 if(blocked()){closeModal();toast('Ative Atlas, Vega e Blender para continuar.');return}
 produceSample(refTask().planned);log('Plano confirmado pelo diretor.','review');render();compareAsset()
}
