// Shared view state. Project data remains in this browser.
Object.assign(paths,{
 network:'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4',
 chat:'M6 19l-3 2V6q0-3 3-3h12q3 0 3 3v10q0 3-3 3zM7 9h10M7 13h6',
 at:'M16 12a4 4 0 1 1-4-4q4 0 4 4M16 8v6q0 5 4 1a9 9 0 1 0-4 5',
 mic:'M9 5a3 3 0 1 1 6 0v6a3 3 0 0 1-6 0zM5 10a7 7 0 0 0 14 0M12 17v5M9 22h6',
 expand:'M14 4h6v6M20 4l-7 7M10 20H4v-6m0 6 7-7',
 clip:'M20 11l-8 8A6 6 0 1 1 4 11l8-8a4 4 0 1 1 6 6l-8 8a2 2 0 0 1-3-3l8-8',
 stop:'M6 6h12v12H6z',pause:'M8 5v14m8-14v14',
 list:'M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5',
 alert:'M12 3 2 21h20L12 3zM12 10v4M12 17h.01',
 compare:'M12 2v20M8 5H3v14h5M16 5h5v14h-5',
 eye:'M2 12q10-16 20 0-10 16-20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 audio:'M3 9v6m4-10v14m5-17v20m5-16v12m4-9v6',
 flag:'M5 22V3q4-2 8 0t7 0v11q-3 2-7 0t-8 0',
})
nav[0]='Visão do projeto'
nav.push('Mapa do estúdio','Conversa','Departamentos')
icons.push('network','chat','layers')
const departments=[
 ['Modelagem 3D','Modelagem','box','Inspeção de malha, escala e encaixe.','Atlas','Artista 3D','#ae97ff'],
 ['Direção de arte','Arte','wand','Referências visuais, paleta e silhueta.','Iris','Diretora de arte','#f4b775'],
 ['Engenharia','Engenharia','code','Mecânicas, código e comportamento em jogo.','Byte','Programador','#60cfbc'],
 ['Animação e rig','Animação','activity','Poses, ritmo e pontos de contato.','Luna','Animadora','#80b6ff'],
 ['Qualidade','QA','review','Verificações independentes de cada versão.','Vega','Analista de QA','#62d7b6'],
 ['Figurino e materiais','Figurino','layers','Moldes, caimento e colisões.','Linho','Figurinista','#ed94bb'],
 ['Game design','Design','game','Regras, economia e balanceamento.','Dado','Game designer','#ffcb80'],
 ['Mundo e fases','Mundo','image','Rotas, câmera e pontos de interesse.','Terra','Level designer','#a5d799'],
 ['Narrativa','Narrativa','flow','Eventos, escolhas e continuidade.','Lore','Roteirista','#d199ed'],
 ['Interface e UX','Interface','home','HUD, legibilidade e interação.','Pixel','UI designer','#af99ff'],
 ['Áudio','Áudio','audio','Eventos sonoros e mixagem.','Eco','Designer de som','#92acf4'],
 ['Arte técnica','Integração','plug','Importação e desempenho na engine.','Nexo','Artista técnico','#eb9c77'],
 ['Builds e distribuição','Builds','box','Pacotes, versões e destinos.','Bolt','Engenheiro de build','#89bcec'],
 ['Produção e operações','Produção','flag','Marcos, filas e dependências.','Tempo','Produtor','#a89bfd']
].map(([name,tag,icon,summary,agent,role,color],i)=>({name,tag,icon,summary,agent,role,color,i}))
for(const d of departments.slice(4)){agents.push(d.agent);roles.push(d.role);colors.push(d.color)}
let dept=0, mapView=0, choice=1, animationId, motionPlaying=false
const refTask=()=>p.tasks.find(t=>t.asset===1)
const idx=t=>p.tasks.indexOf(t)
const uid=()=>Math.random().toString(36).slice(2)+Date.now().toString(36)
const assetPic=()=>pid?'brooch.webp':'sling.webp'
const target=()=>pid?'Broche do manto':'Estilingue de freixo'
const manager='<span class="managerLogo">'+logo+'</span>'
const header=(a,b)=>'<div class="between wrapMobile areaTitle"><div><h1>'+a+'</h1>'+(b?'<p>'+b+'</p>':'')+'</div></div>'
const flag=(s,type='')=>'<span class="tag '+type+'">'+s+'</span>'
const status=(s,c)=>'<span class="state" style="color:'+c+'"><i></i>'+s+'</span>'
function tabs(items,n,fn){return '<div class="tabs">'+items.map((x,i)=>button(x,fn+'('+i+')','',i===n?'selected':'')).join('')+'</div>'}
function prepareProject(){
 while(p.enabled.length<agents.length)p.enabled.push(true)
 p.tasks.forEach(t=>{t.id??=uid()})
 if(!p.studio){
  p.studio=true;p.goal=90;p.block=true;p.bad=false;p.messages=[];p.voice=[];p.audit=[];p.scale=90;p.original=100;p.marks={};p.params={};p.threads=['Geral'];p.active=0
  refTask().desc=pid?'Reduzir o broche em 10% sem mover a presilha. Manter o relevo e o material.':'Reduzir o estilingue em 10% em torno da empunhadura. Preservar a pose, os materiais e a câmera.'
  refTask().ai=0
  p.messages.push({msg:'Preparei uma versão de '+target()+'. A escala foi reduzida em 10% e as verificações passaram. Você pode comparar as duas versões.',task:refTask().id,thread:0})
  save()
 }
}
function restoreDemo(){cancelVoice();clearProjectFiles();db.projects[pid]=p=seed(pid);save();go(10)}
function stopMotion(){motionPlaying=false;cancelAnimationFrame(animationId)}
function afterPage(){
 document.body.dataset.page=page
 document.title=(page===13?departments[dept].name:nav[page])+' · VultorStudio'
 if(page===13&&dept===3)pose()
 if(page===13&&dept===0)updateScale();if(page===13)document.querySelector('.crumb b').textContent=departments[dept].name
}
function openDept(i){dept=i;go(13)}
function setMap(v){mapView=v;render()}
function work(i){return p.tasks.filter(t=>t.stage!==3&&(t.agent===i||t.team?.includes(i)))}
function areaState(i){
 const t=work(i),r=refTask()
 if(!p.enabled[i])return ['Pausado','#abadba','Agente indisponível']
 if(i===0&&!p.connected[0])return ['Sem conexão','#ffa08d','Reconecte o Blender']
 if(i===3&&p.block)return ['Bloqueado','#ffaf78',pid?'Falta o molde da gola':'Aguarda o rig de Bram']
 if(i===4){
  if(p.bad)return ['Falhou','#ff958e',p.bad==='scale'?'Escala fora do limite':'Ponto de apoio fora do limite']
  if(r.stage===1)return ['Na fila','#dfc384','Aguarda nova candidata']
  if(t.some(x=>x.stage===1))return ['Em produção','#7ed7ea',t.find(x=>x.stage===1).name]
  return ['Validado','#6cdeb7','4 de 4 testes passaram']
 }
 const a=t.find(t=>t.stage===1)||(i===0&&r.stage===2?r:t.find(t=>t.stage===2))||t[0]
 if(!a)return ['Disponível','#aeb1c0','Sem entregas pendentes']
 return [a.stage===1?'Em produção':a.stage===2?'Em revisão':'Na fila',a.stage===1?'#83c6ff':a.stage===2?'#cfb4ff':'#c4c6d1',a.name]
}
function deptMark(i){let d=departments[i];return '<span class="deptMark" style="--hue:'+d.color+'">'+ic(d.icon)+'</span>'}
function nodeCard(i){
 const d=departments[i],[s,c,a]=areaState(i)
 return button(`<div class="row nodeHead">${deptMark(i)}<div class="group grow"><b>${d.name}</b>${status(s,c)}</div>${ic('next')}</div><div class="nodeTask ellipsis">${esc(a)}</div><div class="nodeFoot">${bot(i)} ${d.agent}<small>${i===4?'QA':work(i).length+' na fila'}</small></div>`,'openDept('+i+')','','node dep'+i)
}
function blockInfo(){
 if(!p.bad&&p.connected[0]&&(!p.enabled[0]||!p.enabled[4])&&(mapView===1||!p.block))return dialog('Agente pausado','<p>Reative os especialistas para prosseguir.</p>'+end(button('Ver agentes','go(5)','users','primary')))
 let reason=p.bad?'A última simulação falhou. Confira a medida no QA, corrija a peça e repita os testes.':!p.connected[0]?'O Blender foi desconectado. Reative a conexão de demonstração.':pid?'A animação da capa depende da revisão da gola. O gestor pode solicitar o molde ao Figurino.':'Luna aguarda o rig de Bram para corrigir a passada. O gestor pode priorizar a verificação com Atlas.'
 dialog('Resolver bloqueio','<p>'+reason+'</p>'+end(p.bad?button('Abrir QA','openDept(4)','review','primary'):!p.connected[0]?button('Abrir conexões','go(8)','plug','primary'):button('Priorizar com o gestor','unblock()','spark','primary')))
}
function unblock(){p.block=false;addMessage('Priorizei a dependência de Animação. A equipe recebeu '+(pid?'o molde revisado.':'o rig revisado.')+' A reprodução já está disponível.');log('O gestor liberou a etapa de animação.','check');go(10);toast('Simulação concluída. Animação liberada.')}
function factory(){
 let blockers=Number(!p.enabled[0]||!p.enabled[4])+Number(p.block)+Number(!!p.bad)+Number(!p.connected[0])
 const r=refTask(),mode=mapView===1, ids=mode?[0,4]:[1,0,3,4]
 const edges=mode?['M250 200H500','M750 200H500']:['M238 101 H341 Q362 101 362 122 V180 Q362 200 383 200 H500','M762 101 H659 Q638 101 638 122 V180 Q638 200 617 200 H500','M238 299 H341 Q362 299 362 278 V220 Q362 200 383 200 H500','M762 299 H659 Q638 299 638 278 V220 Q638 200 617 200 H500']
 if(mode)blockers=Number(!!p.bad)+Number(!p.connected[0])+Number(!p.enabled[0]||!p.enabled[4])
 return `<section class="panorama"><img src="g${pid}.webp" alt=""><div><button class="projectName" onclick="projects()">${names[pid]} ${ic('swap')}</button><div class="row counters">${button(mode?(r.stage===2?'1 em revisão':stages[r.stage]):pending().length+' em revisão',mode?'compareAsset()':'go(3)','review','counter')}${blockers?button(blockers+(blockers===1?' bloqueio':' bloqueios'),'blockInfo()','alert','counter amber'):flag('Sem bloqueios','ready')}</div></div>${mode?button('Testar pedido','startExample()','chat','frost'):button(r.stage===2?'Comparar versões':'Ver asset','compareAsset()','compare','frost')}</section>
 <div class="mapHeading between"><h2>Fluxo de produção</h2>${tabs(['Mapa','MVP','Lista'],mapView,'setMap')}</div>
 ${mapView===2?directory(false):`<section class="network ${mode?'onlyMvp':''}">
 <svg class="wires" viewBox="0 0 1000 400" preserveAspectRatio="none" aria-hidden="true">${edges.map((d,i)=>`<path d="${d}" stroke="${colors[ids[i]]}"/><path class="signal" d="${d}" stroke="${colors[ids[i]]}"/>`).join('')}${mode?'':'<path d="M180 100V300 M820 100V300" stroke="#7d839e" stroke-dasharray="4 6"/>'}</svg>
 ${button(manager+'<b>Gestor</b><small>'+providers[p.ai]+'</small>','go(11)','','hub','Conversar com o gestor')}
 ${ids.map(nodeCard).join('')}
 ${mode?'':button(ic('layers'),'handoff(0)','','joint jl','Dependência de animação')+button(ic('compare'),'handoff(1)','','joint jr','Entrega para QA')}
 </section>`}
 ${mode?mvpAsset():''}<section class="activity">${section('Atividade recente',1,null,'Ver produção')}<div class="list">${logs()}</div></section>`
}
function handoff(right){dialog(right?'Modelagem 3D e QA':'Arte e animação',right?'<p>'+target()+' · v0'+refTask().v+'</p><div class="info">'+areaState(4)[2]+'</div>'+end(button('Abrir validação','openDept(4)','review','primary')):'<p>'+areaState(3)[2]+'</p>'+end(p.block?button('Entender bloqueio','blockInfo()','alert','primary'):button('Ver animação','openDept(3)','activity','primary')))}
function directory(head=true){return (head?header('Departamentos','Abra uma área para inspecionar o trabalho da equipe.'):'')+'<div class="directory">'+departments.map(d=>button(deptMark(d.i)+'<div class="group grow"><b>'+d.name+'</b><small>'+d.summary+'</small></div>'+status(...areaState(d.i))+ic('next'),'openDept('+d.i+')','','deptRow')).join('')+'</div>'}
function team(){return title('Acompanhe os especialistas. As solicitações passam pelo gestor.')+'<div class="grid">'+departments.map(d=>'<section class="panel">'+agentRow(d.i)+'<p>'+d.summary+'</p>'+button(d.name,'openDept('+d.i+')',d.icon)+'</section>').join('')+'</div>'}

function startExample(){newTask();exampleOrder()}
function mvpAsset(){
 const t=refTask(),st=p.bad?'Requer correção':t.stage===3?'Aprovado':t.stage===2?'Para sua aprovação':'Ajustes em curso'
 return `<section class="deliverable"><div class="miniProp"><img src="${assetPic()}" alt=""></div><div class="grow"><small>${st} · ${version(t)}</small><h2>${target()}</h2><p>${p.scale}% da escala original · ${p.bad?'QA bloqueado':t.stage===1?'Em andamento':'4 testes passaram'}</p></div>${button('Comparar versões','compareAsset()','compare','primary')}</section>`
}
