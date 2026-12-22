// Department workspaces and the interactive asset review.
const version=t=>'v'+String(t.v).padStart(2,'0')
const blocked=()=>!p.enabled[0]||!p.enabled[4]||!p.connected[0]
const canApprove=()=>!p.bad&&!blocked()&&refTask().stage===2
let sampleFrame=0, speed=1, compareMode=0
function workspace(){
 const d=departments[dept]
 const personal=work(dept)
 return `<div class="sectionBar">${button('Mapa do estúdio','go(10)','network','link')} · ${button('Departamentos','go(12)','','link')} ${status(...areaState(dept))}</div>
 <div class="row areaTitle">${deptMark(dept)}<div><h1>${d.name}</h1><small>${d.summary}</small></div></div>
 <div class="workspace"><div class="stack">${[modelArea,artArea,engineering,animation,qaArea][dept]?.()||extended(dept)}</div>
 <section class="panel workSide"><h2>Especialista</h2>${agentRow(dept)}
 ${button('Levar ao gestor','newTask(undefined,'+dept+')','at','btn')}
 <h3 class="spaced">Entregas em curso</h3>${personal.map(taskCard).join('')||'<small>'+esc(areaState(dept)[2])+'</small>'}
 <h3 class="spaced">Dependências</h3>${related(dept).map(i=>option(departments[i].name,areaState(i)[0],'openDept('+i+')',deptMark(i))).join('')}
 </section></div>`
}
function related(i){return [[1,4],[0,5],[6,4],[0,4],[0,2],[0,3],[7,2],[1,6],[6,9],[1,2],[3,7],[0,12],[11,4],[12,4]][i]}
function propView(scale,label,id=''){
 return `<div class="stage turn"><span class="tag">${label}</span><img alt="${target()}" class="prop" ${id?'id="'+id+'"':''} style="--origin:50% ${pid?50:77}%;--scale:${scale/100}" src="${assetPic()}"></div>`
}
function range(id,label,value,min=0,max=100,handler=''){return `<label class="rangeLabel">${label}<input type="range" id="${id}" min="${min}" max="${max}" value="${value}" oninput="${handler}"><b id="${id}Value">${value}</b></label>`}
function modelArea(){
 return `<div class="panel"><div class="between"><h2>${target()}</h2>${flag('Prévia 2D · '+version(refTask()))}</div>
 ${propView(p.scale,'Escala relativa','modelImg')}
 ${range('scale','Escala',p.scale,60,115,'updateScale()')}${range('rotation','Rotação',0,-90,90,'updateScale()')}
 <div class="stats"><span><small>Altura simulada</small><b id="heightLabel"></b></span><span><small>Triângulos</small><b>${pid?'2.864':'1.420'}</b></span><span><small>Limite</small><b>${pid?'3.000':'1.500'}</b></span></div>
 <div class="end">${button('Comparar','compareAsset()','compare')}${button('Testar no QA','simulateModel()','play','primary')}</div></div>
 <div class="panel"><h2>Referência da peça</h2><img class="wide" alt="Referência de criação" src="${img(1)}"><p>${esc(refTask().desc)}</p><small>Demonstração visual. Nenhuma malha foi importada.</small></div>`
}
function updateScale(){let a=+$('scale').value,b=+$('rotation').value;$('modelImg').style.setProperty('--scale',a/100);$('modelImg').style.setProperty('--rot',b+'deg');$('scaleValue').textContent=a+'%';$('rotationValue').textContent=b+'°';$('heightLabel').textContent=((pid?42:160)*a/100).toFixed(1).replace('.',',')+' mm'}
function simulateModel(){
 if(blocked())return toast('Ative o Blender, Atlas e Vega para simular a produção.')
 const t=refTask();p.scale=+$('scale').value;p.bad=Math.abs(p.scale-(p.goal??90))>1?'scale':false;t.stage=2;t.v++;reportMove(t);log('Vega verificou '+target()+' · '+version(t),'review');openDept(4)
}
function qaLines(){
 let tests=[['Dimensão alvo · '+(p.goal??90)+'% ± 1 p.p.',p.scale+'%',Math.abs(p.scale-(p.goal??90))<=1],['Deslocamento do apoio ≤ 2 mm',p.bad==='anchor'?'8,2 mm':'0,8 mm',p.bad!=='anchor'],['Materiais preservados','Sem alterações',true],['Pose e câmera','Sem alterações',true]]
 return tests.map(([n,v,ok])=>'<div class="testLine '+(ok?'':'fail')+'">'+ic(ok?'check':'alert')+'<span>'+n+'</span><small>'+v+'</small></div>').join('')
}
function simulateQA(fail){
 const t=refTask()
 if(blocked())return toast('Reative Modelagem, QA e a conexão com o Blender.')
 if(fail){p.bad='anchor';p.scale=p.goal??90}else{p.bad=false;p.scale=p.goal??90}
 t.stage=2;t.v++
 let msg=fail?'QA bloqueou a candidata. O ponto de apoio se deslocou 8,2 mm.':'Revalidei o encaixe. Os quatro testes passaram e a versão está pronta para sua aprovação.'
 p.audit.unshift(version(t)+' · '+msg);addMessage(msg,t);log(msg,fail?'alert':'review');render();toast(fail?'Falha de teste simulada.':'Nova versão disponível.')
}
function qaArea(){
 const t=refTask()
 return `<section class="panel"><div class="between"><h2>${target()} · ${version(t)}</h2>${flag('Dados simulados')}</div>
 ${status(p.bad?'Aprovação bloqueada':t.stage===1?'Aguardando nova versão':'4 de 4 verificações passaram',p.bad?'#ffa689':'#6cdeb7')}${qaLines()}
 <div class="info">${p.bad?(p.bad==='scale'?'Escala fora da tolerância.':'O encaixe saiu do ponto de apoio.')+' O gestor pode solicitar uma nova versão.':'O original fica preservado. A aprovação vale apenas para esta versão.'}</div>
 <div class="end">${button('Simular falha','simulateQA(true)','alert')}${button(p.bad?'Corrigir e revalidar':'Repetir teste','simulateQA(false)','play')}${button('Ver comparativo','compareAsset()','compare','primary')}</div></section>
 <div class="panel"><h2>Histórico de versões</h2>${historyList()}${button('Playtests do projeto','go(7)','game')}</div>`
}
function historyList(){
 return (p.audit.length?p.audit.slice(0,8).map(x=>'<div class="testLine">'+ic('clock')+esc(x)+'</div>').join(''):'<p>Primeira candidata disponível para revisão.</p>')
}
function setCompare(i){compareMode=i;compareAsset(i)}
function compareAsset(mode=0){
 const t=refTask(),left=propView(p.original,'A · Base '+p.original+'%'),right=propView(p.scale,'B · '+version(t)+' · '+p.scale+'%')
 dialog(target(),tabs(['Lado a lado','Base','Candidata'],mode,'setCompare')+'<div class="comparison '+(mode?'one':'')+'">'+(mode===2?'':left)+(mode===1?'':right)+'</div><div class="versionNote">'+esc(t.desc)+'</div><div class="between spaced wrapMobile">'+status(p.bad?'Falha de QA':t.stage===3?'Versão aprovada':t.stage===1?'Em ajustes':blocked()?'Equipe indisponível':'QA · 4 testes passaram',p.bad||blocked()?'#ffa77c':'#78dfb7')+button('Detalhar validação','openDept(4)','review','link')+'</div><small>Escala simulada sobre imagem de referência.</small>'+(t.note?'<p class="notes">Pedido de ajuste · '+esc(t.note)+'</p>':'')+attachmentHTML(t.files)+''+end(button('Modelagem','openDept(0)','box')+button('Pedir ajustes','feedback('+idx(t)+')','chat')+(t.planned!=null?button('Confirmar plano','confirmSample()','check','primary'):canApprove()?button('Aprovar '+version(t),'move('+idx(t)+',3)','check','primary'):t.stage===1?button('Simular nova versão','simulateQA(false);compareAsset()','play','primary'):p.bad?button('Resolver no QA','openDept(4)','review','primary'):'')),'compareView');hydrateFiles()
}
function artArea(){
 return `<section class="panel"><h2>Prancha de referências</h2><img src="${img(choice)}" class="wide" alt="${artNames[pid][choice]}"><div class="toolbar">${types.map((n,i)=>button(n+(i===p.primaryRef?' · Principal':''),'choice='+i+';render()','','btn '+(i===choice?'active':''))).join('')}</div><div class="palette">${palette[pid].map((c,i)=>button('<i style="background:'+c+'"></i>'+c,'swatch('+i+')')).join('')}</div><p>${esc(p.guide)}</p><div class="end">${button('Editar guia','go(4)','wand')}${button('Fixar referência','p.primaryRef=choice;save();render()','check','primary')}</div></section>`
}
function swatch(i){dialog('Cor de referência','<div class="swatch" style="background:'+palette[pid][i]+'"></div><label>Hexadecimal<input readonly onclick="this.select()" value="'+palette[pid][i]+'"></label>')}
function engineering(){return `<section class="panel"><h2>${pid?'Ciclo de infecção':'Coleta de tomates'}</h2><p>${pid?'Impedir que o efeito avance duas vezes no mesmo ciclo.':'Retirar o tomate do jardim apenas depois de confirmar espaço no inventário.'}</p><div class="info">${pid?'if (cycle === lastCycle) return':'if (!inventory.canCarry(item)) return'}</div>${testNames[pid].map((s,i)=>'<label class="check"><input type="checkbox" '+(p.tests[i]?'checked':'')+' onchange="p.tests['+i+']=this.checked;save()">'+s+'</label>').join('')}<div class="end">${button('Ver playtests','go(7)','game')}${button('Registrar problema','newTask(undefined,2)','plus','primary')}</div></section>`}
function animation(){return `<div class="panel"><div class="between"><h2>Ciclo de corrida</h2>${flag('Rig ilustrativo')}</div>
 <div class="stage figure"><svg id="skeleton" viewBox="0 0 330 220"></svg></div>
 <div class="timeline">${range('frame','Quadro',sampleFrame,0,23,'sampleFrame=+this.value;pose()')}</div>
 <div class="between wrapMobile"><button class="primary" id="playMotion" onclick="toggleMotion()">${ic('play')} Reproduzir</button>${tabs(['0,5×','1×','2×'],[.5,1,2].indexOf(speed),'setSpeed')}</div>
 <div class="end">${button('Comentar quadro','askFrame()','chat')}</div>${p.block?'<div class="info">Clipe final bloqueado. '+button('Ver motivo','blockInfo()','','link')+'</div>':''}</div>`}
function askFrame(){newTask('Revisar o quadro '+sampleFrame+' da corrida em '+speed+'×. ',3)}
function pose(){
 if(!$('skeleton'))return
 const a=sampleFrame/24*2*Math.PI,hip=112+5*Math.cos(2*a)
 function limb(x,y,len,beta){return [x+len*Math.sin(beta),y+len*Math.cos(beta)]}
 const arm=(s,leg=false)=>{
 let phase=a+s*Math.PI,base=leg?[160,hip]:[177,hip-51],theta=(leg?.3:-.25)+(leg?1:-1)*Math.cos(phase)*.85
 let k=limb(...base,leg?40:32,theta),tip=limb(...k,leg?45:31,theta+(leg?-.84+.71*Math.sin(phase):1.3)),col=s?'#b6a0ff':'#726b91'
 return `<path d="M${base}L${k} ${tip} ${leg?'l14 -2':''}" stroke="${col}" stroke-width="9" fill="none"/><circle cx="${k[0]}" cy="${k[1]}" r="4" fill="#ebe6ff"/>`}
 $('skeleton').innerHTML=`<path d="M25 200H305" stroke="#616171"/>${arm(0,true)+arm(0)}<path d="M160 ${hip}l17 -51" stroke="#e4dcff" stroke-width="14"/><circle cx="183" cy="${hip-76}" r="15" fill="#ded7ff"/>${arm(1,true)+arm(1)}`
 $('frame').value=sampleFrame;$('frameValue').textContent=sampleFrame
}
function setSpeed(n){stopMotion();speed=[.5,1,2][n];render()}
function toggleMotion(){
 if(motionPlaying){stopMotion();$('playMotion').innerHTML=ic('play')+' Reproduzir';return}
 motionPlaying=true;$('playMotion').innerHTML=ic('pause')+' Pausar';let last=performance.now()
 function loop(now){if(!motionPlaying||!$('skeleton'))return;if(now-last>1000/24/speed){sampleFrame=(sampleFrame+1)%24;pose();last=now}animationId=requestAnimationFrame(loop)}
 animationId=requestAnimationFrame(loop)
}

function extended(i){
 const param=p.params[i]??0
 let nameset=['Corpo','Gola','Capuz E','Capuz D'],name=pid?'Manto de Konrad':'Casaco de Bram'
 let parts={
  5:[name,`<div class="stage figure"><svg viewBox="0 0 400 200">${['M60 24Q99 80 138 24L199 160Q100 197 3 160Z','M203 25Q275 60 356 25L360 50Q280 92 199 50Z','M212 157V112Q235 54 280 135V164Z','M373 157V112Q350 54 303 135V164Z'].map((x,j)=>'<path stroke="#c9b2ff" fill="'+(j===param?'#7961af':'#373449')+'" d="'+x+'"/>').join('')}</svg></div>${tabs(nameset,param,'parameter')}<p>${['Conferir o caimento nos ombros.','Revisar as costuras junto ao pescoço.','Testar o recorte esquerdo em movimento.','Validar a simetria do capuz.'][param]}</p>`],
  6:['Simulação de coleta',range('capacity','Itens por viagem',param||3,1,10,'storeNumber(this);document.getElementById("trips").textContent=Math.ceil(30/this.value)')+'<p>Para recolher 30 itens, são necessárias <b id="trips">'+Math.ceil(30/(param||3))+'</b> viagens.</p>'],
  7:['Rotas do cenário','<div class="mockHud" style="background-image:url('+img(2)+')"><b>Partida</b><b>'+['Atalho','Ponte','Abrigo'][param]+'</b></div><div class="spaced">'+tabs(['Atalho','Ponte','Abrigo'],param,'parameter')+'</div><p>'+['12 m · Acesso exposto','24 m · Passagem estreita','36 m · Cobertura alta'][param]+'</p>'],
  8:['Escolha narrativa','<div class="info">'+(pid?'A vila perde a última tocha.':'A última colheita desapareceu.')+'</div>'+tabs(['Investigar','Pedir ajuda'],param,'parameter')+'<p>'+(param?'O clã se reúne. Uma missão coletiva fica disponível.':'Uma trilha leva à floresta e libera um novo objetivo.')+'</p>'],
  9:['Prévia do HUD','<div class="mockHud" style="background-image:url(g'+pid+'.webp)"><b id="hud" style="font-size:'+(param||100)+'%">♥ 86 / 100</b><b>02 / 04</b></div>'+range('hudScale','Escala do HUD (%)',param||100,70,170,'storeNumber(this);document.getElementById("hud").style.fontSize=this.value+"%"')],
  10:['Mixer de eventos', ['Passos','Ambiente','Música'].map((s,k)=>range('audio'+k,s,p.params['audio'+k]??70,0,100,'p.params[this.id]=+this.value;save();document.getElementById(this.id+"Value").textContent=this.value')).join('')+'<p>Níveis relativos de demonstração. Nenhuma faixa carregada.</p>'],
  11:['Importação na engine',['Escala em centímetros','Mapeamento de materiais','Colisões simplificadas','Esqueleto compatível'].map((s,j)=>'<label class="check"><input type="checkbox" '+(p.marks[j]?'checked':'')+' onchange="p.marks['+j+']=this.checked;save()">'+s+'</label>').join('')],
  12:['Build local · Windows','<div class="steps">'+['Compilar','Empacotar','Validar'].map((s,j)=>'<span class="'+(j<param?'done':'')+'">'+(j<param?'✓ ':'')+s+'</span>').join('')+'</div><p>'+(param===3?'Simulação concluída. Nenhum arquivo publicado.':'Prévia do processo de distribuição.')+'</p>'+button(param===3?'Reiniciar':'Simular etapa','parameter('+(param+1)%4+')','play','primary')],
  13:['Meta da produção','<p>'+p.tasks.filter(t=>t.stage===3).length+' de '+p.tasks.length+' tarefas concluídas.</p><progress max="'+p.tasks.length+'" value="'+p.tasks.filter(t=>t.stage===3).length+'"></progress>'+p.tasks.filter(t=>t.stage<3).slice(0,4).map(t=>option(t.name,stages[t.stage],'inspect('+idx(t)+')',bot(t.agent))).join('')]
 }[i]
 return '<div class="panel"><h2>'+parts[0]+'</h2>'+parts[1]+'</div>'
}
function parameter(n){p.params[dept]=n;save();render()}
function storeNumber(el){p.params[dept]=+el.value;save();$(el.id+'Value').textContent=el.value}

