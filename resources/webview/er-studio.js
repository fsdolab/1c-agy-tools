(()=>{
'use strict';
const vscode=acquireVsCodeApi(),D=document,B=D.body,MINZ=.08,MAXZ=5,CULL=40,ELZ=.55,CMAX=50,CAP=1000;
const $=(s)=>D.querySelector(s),qa=(s)=>[...D.querySelectorAll(s)],clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const mk=(t,c,x)=>{const e=D.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e;};
const on=(s,ev,fn,o)=>$(s)?.addEventListener(ev,fn,o),txt=(s,v)=>{const e=$(s);if(e)e.textContent=v;};
const post=(type,payload)=>vscode.postMessage(payload===undefined?{type}:{type,payload});
const cvs=$('#er-canvas'),ctx=cvs?.getContext('2d')??null,crect=()=>cvs.getBoundingClientRect();
const S={scope:{kind:'selection',label:'',seeds:[],hops:0,objectTypes:[],relationKinds:null},sub:{nodes:[],edges:[]},layout:{nodes:[],edges:[],bounds:{minX:0,minY:0,width:0,height:0}},trunc:false,full:0,cat:[],ready:false,fmts:['mermaid','svg','png','drawio'],fmt:'mermaid',dir:'LR',cnts:new Map(),lbl:{showType:false,showName:true,showSynonym:false},tLbl:{},rLbl:{},rGrp:[],tAcc:{},eAcc:{},selN:null,selE:-1,hl:null};
const cam={px:40,py:40,z:1,anim:null},sc={nodes:[],byKey:new Map(),edges:[],bounds:{minX:0,minY:0,width:0,height:0}};
let th=null,dirty=true,raf=0,matches=[],actIdx=-1;
const setStat=(v)=>txt('#er-status',v),setLoad=(a)=>{const e=$('#er-loading');if(e)e.hidden=!a;};
const setSel=(n,e,h)=>{S.selN=n;S.selE=e;S.hl=h;};
function parseClr(v){
	if(!v)return null;
	const s=v.trim(),h=/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
	if(h){const d=h[1].length<=4?[...h[1]].map((c)=>c+c).join(''):h[1],ch=(i)=>parseInt(d.slice(i*2,i*2+2),16);return{r:ch(0),g:ch(1),b:ch(2),a:d.length===8?ch(3)/255:1};}
	const m=/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
	if(!m)return null;
	const a=m[4]===undefined?1:m[4].endsWith('%')?parseFloat(m[4])/100:parseFloat(m[4]);
	return{r:+m[1],g:+m[2],b:+m[3],a:clamp(a,0,1)};
}
const mix=(a,b,s)=>({r:a.r*s+b.r*(1-s),g:a.g*s+b.g*(1-s),b:a.b*s+b.b*(1-s),a:1});
const opq=(c,bg)=>c.a>=1?c:mix(c,bg,c.a);
const lum=(c)=>{const f=(x)=>{const u=x/255;return u<=.03928?u/12.92:((u+.055)/1.055)**2.4;};return .2126*f(c.r)+.7152*f(c.g)+.0722*f(c.b);};
const wcag=(a,b)=>{const la=lum(a),lb=lum(b);return(Math.max(la,lb)+.05)/(Math.min(la,lb)+.05);};
const rgb=(c)=>`rgb(${Math.round(clamp(c.r,0,255))},${Math.round(clamp(c.g,0,255))},${Math.round(clamp(c.b,0,255))})`;
const fitC=(c,bg,fg,r)=>{for(let s=1;s>0;s-=.05){const k=mix(c,fg,s);if(wcag(k,bg)>=r)return k;}return fg;};
function readTheme(){
	function g(n){return getComputedStyle(B).getPropertyValue(n).trim();}
	const lt=B.classList.contains('vscode-light')||B.classList.contains('vscode-high-contrast-light'),fb=lt?['#ffffff','#3b3b3b','#616161','#b8860b','#c56e00']:['#1f1f1f','#cccccc','#9d9d9d','#cca700','#d18616'];
	const pr=mk('span');pr.hidden=true;B.appendChild(pr);
	const rc=(n,d)=>{const raw=g(n);let p=parseClr(raw);if(!p&&raw){pr.style.color='';pr.style.color=raw;if(pr.style.color)p=parseClr(getComputedStyle(pr).color);}return p||parseClr(d);};
	let bg,fg,muted,seed,sel;
	try{bg=opq(rc('--vscode-editor-background',fb[0]),{r:255,g:255,b:255,a:1});fg=opq(rc('--vscode-editor-foreground',fb[1]),bg);muted=opq(rc('--vscode-descriptionForeground',fb[2]),bg);seed=opq(rc('--vscode-charts-yellow',fb[3]),bg);sel=opq(rc('--vscode-charts-orange',fb[4]),bg);}finally{pr.remove();}
	const ak=B.dataset.vscodeThemeKind,kind=ak?.startsWith('vscode-')?ak.slice(7):(lum(bg)>.5?'light':'dark'),hc=kind==='high-contrast'||kind==='high-contrast-light',tint=kind==='dark'?.28:kind==='high-contrast-light'?.1:.18;
	return{kind,hc,tint,bg,fg,muted,bgCss:rgb(bg),fgCss:rgb(fg),mutedCss:rgb(muted),seedCss:rgb(fitC(seed,bg,fg,3)),selCss:rgb(fitC(sel,bg,fg,3)),lineCss:rgb(fitC(mix(fg,bg,.45),bg,fg,3)),font:g('--vscode-font-family')||'sans-serif',nc:new Map(),ec:new Map()};
}
function nodePal(ot){
	const t=th||(th=readTheme()),k=String(ot||'').toLowerCase();let c=t.nc.get(k);if(c)return c;
	const hex=S.tAcc[k]||S.tAcc[ot],base=(hex&&parseClr(hex))||t.muted,fill=mix(base,t.bg,t.tint);let tx=t.fg;
	if(wcag(tx,fill)<4.5){const b={r:0,g:0,b:0,a:1},w={r:255,g:255,b:255,a:1};tx=wcag(b,fill)>=wcag(w,fill)?b:w;}
	c={fill:rgb(fill),border:rgb(fitC(base,t.bg,t.fg,3)),text:rgb(tx)};t.nc.set(k,c);return c;
}
function edgePal(kind){
	const t=th||(th=readTheme());let c=t.ec.get(kind);if(c)return c;
	const acc=S.eAcc[kind],sub=kind==='subsystemMembership'||kind==='subsystemNesting';let color=t.lineCss;
	if(acc?.color){const p=parseClr(acc.color);if(p)color=rgb(fitC(p,t.bg,t.fg,3));}
	c={color,style:acc?.style||(sub?'dashed':'solid'),arrow:acc?.arrow||'triangle',width:acc?.width||(sub?1:1.5)};t.ec.set(kind,c);return c;
}
const relLbl=(k)=>S.rLbl[k]||k;
const fmtLbl=(n)=>[S.lbl.showType?(S.tLbl[n.objectType]||n.objectType):'',S.lbl.showName?n.name:'',S.lbl.showSynonym?n.synonym:''].filter(Boolean).join('\n')||n.name;
function humanVia(p){
	if(/^(content|rights|owners|use|documents|registerRecords|basedOn|registeredDocuments|childObjects|source|commandParameterType)\[/.test(p)||/^(location|handler|methodName|chartOfAccounts|chartOfCalculationTypes|extDimensionTypes|characteristicExtValues)$/.test(p))return null;
	const a=/^(?:attributes|dimensions|resources)\.([^.[]+)\./.exec(p);if(a)return a[1];
	const ts=/^tabularSections\.([^.[]+)\.attributes\.([^.[]+)\./.exec(p);return ts?`${ts[1]}.${ts[2]}`:null;
}
function boxExit(b,to){
	const cx=b.x+b.width/2,cy=b.y+b.height/2,dx=to.x-cx,dy=to.y-cy;if(!dx&&!dy)return{x:cx,y:cy};
	const s=Math.min(!dx?Infinity:b.width/2/Math.abs(dx),!dy?Infinity:b.height/2/Math.abs(dy));
	return{x:cx+dx*Math.min(s,1),y:cy+dy*Math.min(s,1)};
}
const ctr=(b)=>({x:b.x+b.width/2,y:b.y+b.height/2});
function updBounds(){
	if(!sc.nodes.length){sc.bounds={minX:0,minY:0,width:0,height:0};return;}
	let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
	for(const n of sc.nodes){x0=Math.min(x0,n.x);y0=Math.min(y0,n.y);x1=Math.max(x1,n.x+n.width);y1=Math.max(y1,n.y+n.height);}
	sc.bounds={minX:x0,minY:y0,width:Math.max(1,x1-x0),height:Math.max(1,y1-y0)};
}
function rebuildScene(){
	sc.nodes=[];sc.byKey.clear();sc.edges=[];
	const map=new Map(S.sub.nodes.map((n)=>[n.key,n])),seeds=new Set(S.scope.kind==='selection'?S.scope.seeds:[]);
	const lns=S.layout?.nodes?.length?S.layout.nodes:S.sub.nodes.map((n,i)=>({key:n.key,x:(i%5)*230,y:Math.floor(i/5)*110,width:180,height:56}));
	for(const ln of lns){
		const er=map.get(ln.key);if(!er)continue;
		const sn={key:ln.key,x:ln.x,y:ln.y,width:ln.width||180,height:ln.height||54,isSeed:Boolean(ln.isSeed||seeds.has(ln.key)),er,label:fmtLbl(er)};
		sc.nodes.push(sn);sc.byKey.set(sn.key,sn);
	}
	const les=S.layout?.edges?.length===S.sub.edges.length?S.layout.edges:null;
	S.sub.edges.forEach((e,idx)=>{
		const s=sc.byKey.get(e.sourceKey),t=sc.byKey.get(e.targetKey);if(!s||!t)return;
		const le=les?.[idx],pts=le?.points?.length>=2?le.points.map((p)=>({x:p.x,y:p.y})):[boxExit(s,ctr(t)),boxExit(t,ctr(s))];
		const mid=le?.labelPos?{x:le.labelPos.x,y:le.labelPos.y}:{x:(pts[0].x+pts[pts.length-1].x)/2,y:(pts[0].y+pts[pts.length-1].y)/2};
		sc.edges.push({idx,sourceKey:e.sourceKey,targetKey:e.targetKey,kind:e.kind,cardinality:e.cardinality,via:e.via,points:pts,labelPos:mid,label:le?.label||relLbl(e.kind)});
	});
	updBounds();if(S.selN&&!sc.byKey.has(S.selN)){setSel(null,-1,null);hideSide();}else S.selE=-1;reqRender();
}
function updInc(key){
	for(const e of sc.edges){
		if(e.sourceKey!==key&&e.targetKey!==key)continue;
		const s=sc.byKey.get(e.sourceKey),t=sc.byKey.get(e.targetKey);if(!s||!t)continue;
		e.points=[boxExit(s,ctr(t)),boxExit(t,ctr(s))];e.labelPos={x:(e.points[0].x+e.points[1].x)/2,y:(e.points[0].y+e.points[1].y)/2};
	}
}
const updZ=()=>txt('#er-zoom-reset',`${Math.round(cam.z*100)}%`);
function fitBox(b,pad,anim){
	if(!cvs||b.width<=0||b.height<=0)return;
	const r=crect(),vw=Math.max(100,r.width),vh=Math.max(100,r.height);
	const tz=clamp(Math.min((vw-pad*2)/b.width,(vh-pad*2)/b.height),MINZ,1.5),tx=(vw-b.width*tz)/2-b.minX*tz,ty=(vh-b.height*tz)/2-b.minY*tz;
	if(anim){cam.anim={sx:cam.px,sy:cam.py,sz:cam.z,tx,ty,tz,t0:performance.now(),dur:240};reqRender();}
	else{cam.anim=null;cam.px=tx;cam.py=ty;cam.z=tz;updZ();reqRender();}
}
function zoomAt(sx,sy,f){cam.anim=null;const nz=clamp(cam.z*f,MINZ,MAXZ),wx=(sx-cam.px)/cam.z,wy=(sy-cam.py)/cam.z;cam.z=nz;cam.px=sx-wx*nz;cam.py=sy-wy*nz;updZ();reqRender();}
function reqRender(){dirty=true;if(!raf)raf=requestAnimationFrame(drawFrame);}
function drawScene(c,w,h,dpr,cm,cull,showEL){
	const t=th||(th=readTheme());c.setTransform(dpr,0,0,dpr,0,0);c.fillStyle=t.bgCss;c.fillRect(0,0,w,h);if(!sc.nodes.length)return;
	c.setTransform(dpr*cm.z,0,0,dpr*cm.z,dpr*cm.px,dpr*cm.py);
	const vx0=cull?(-cm.px-CULL)/cm.z:-Infinity,vy0=cull?(-cm.py-CULL)/cm.z:-Infinity,vx1=cull?(w-cm.px+CULL)/cm.z:Infinity,vy1=cull?(h-cm.py+CULL)/cm.z:Infinity;
	const hl=S.hl,hasE=S.selE>=0;c.textAlign='center';c.textBaseline='middle';c.font=`9px ${t.font}`;
	for(const e of sc.edges){
		let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
		for(const p of e.points){x0=Math.min(x0,p.x);y0=Math.min(y0,p.y);x1=Math.max(x1,p.x);y1=Math.max(y1,p.y);}
		if(cull&&(x1+20<vx0||x0-20>vx1||y1+20<vy0||y0-20>vy1))continue;
		const pal=edgePal(e.kind),isSel=e.idx===S.selE,lit=hl?(hl.has(e.sourceKey)&&hl.has(e.targetKey)&&(e.sourceKey===S.selN||e.targetKey===S.selN)):(!hasE||isSel);
		c.globalAlpha=lit?1:.14;c.strokeStyle=isSel?t.selCss:pal.color;c.fillStyle=c.strokeStyle;c.lineWidth=isSel?3:pal.width;
		c.setLineDash(pal.style==='dashed'?[6,4]:pal.style==='dotted'?[2,3]:[]);
		c.beginPath();c.moveTo(e.points[0].x,e.points[0].y);for(let i=1;i<e.points.length;i++)c.lineTo(e.points[i].x,e.points[i].y);c.stroke();c.setLineDash([]);
		const p1=e.points[e.points.length-2],p2=e.points[e.points.length-1],ang=Math.atan2(p2.y-p1.y,p2.x-p1.x);
		if(pal.arrow==='circle'){c.beginPath();c.arc(p2.x-Math.cos(ang)*4,p2.y-Math.sin(ang)*4,3.5,0,Math.PI*2);c.fill();}
		else if(pal.arrow==='tee'){c.beginPath();c.moveTo(p2.x+Math.sin(ang)*5,p2.y-Math.cos(ang)*5);c.lineTo(p2.x-Math.sin(ang)*5,p2.y+Math.cos(ang)*5);c.lineWidth=2;c.stroke();}
		else{c.beginPath();c.moveTo(p2.x,p2.y);c.lineTo(p2.x-7*Math.cos(ang-.42),p2.y-7*Math.sin(ang-.42));c.lineTo(p2.x-7*Math.cos(ang+.42),p2.y-7*Math.sin(ang+.42));c.closePath();c.fill();}
		if(showEL&&e.label){const l1=String(e.label).split('\n')[0],tw=Math.min(170,c.measureText(l1).width+8);c.fillStyle=t.bgCss;c.fillRect(e.labelPos.x-tw/2,e.labelPos.y-7,tw,14);c.fillStyle=t.mutedCss;c.fillText(l1,e.labelPos.x,e.labelPos.y,166);}
	}
	for(const n of sc.nodes){
		if(cull&&(n.x+n.width<vx0||n.x>vx1||n.y+n.height<vy0||n.y>vy1))continue;
		const isSel=n.key===S.selN,se=hasE?sc.edges[S.selE]:null,lit=hl?hl.has(n.key):(!hasE||(se&&(se.sourceKey===n.key||se.targetKey===n.key)));
		const pal=nodePal(n.er.objectType),isSub=n.er.objectType==='Subsystem';
		c.globalAlpha=lit?(n.er.partial&&!t.hc?.85:1):.14;
		c.beginPath();c.roundRect(n.x,n.y,n.width,n.height,6);c.fillStyle=pal.fill;c.fill();
		c.strokeStyle=isSel?t.selCss:n.isSeed?t.seedCss:pal.border;c.lineWidth=isSel?3:n.isSeed?(t.hc?3:2):(t.hc?2:1);
		c.setLineDash(!isSel&&!n.isSeed&&(isSub||n.er.partial)?[5,3]:[]);c.stroke();c.setLineDash([]);
		c.fillStyle=pal.text;c.font=`${isSub?'italic ':''}11px ${t.font}`;
		const ls=n.label.split('\n'),lh=14,sy=n.y+n.height/2-((ls.length-1)*lh)/2;
		for(let i=0;i<ls.length;i++)c.fillText(ls[i],n.x+n.width/2,sy+i*lh,n.width-14);
	}
	c.globalAlpha=1;
}
function drawFrame(now){
	raf=0;
	if(cam.anim){const a=cam.anim,p=clamp((now-a.t0)/a.dur,0,1),e=1-(1-p)**3;cam.px=a.sx+(a.tx-a.sx)*e;cam.py=a.sy+(a.ty-a.sy)*e;cam.z=a.sz+(a.tz-a.sz)*e;updZ();if(p<1)dirty=true;else cam.anim=null;}
	if(dirty&&ctx&&cvs){
		dirty=false;const r=crect(),dpr=Math.min(window.devicePixelRatio||1,3),w=Math.max(1,Math.round(r.width)),h=Math.max(1,Math.round(r.height)),pw=Math.round(w*dpr),ph=Math.round(h*dpr);
		if(cvs.width!==pw||cvs.height!==ph){cvs.width=pw;cvs.height=ph;}
		drawScene(ctx,w,h,dpr,cam,true,cam.z>=ELZ);
	}
	if(dirty&&!raf)raf=requestAnimationFrame(drawFrame);
}
const toW=(sx,sy)=>({x:(sx-cam.px)/cam.z,y:(sy-cam.py)/cam.z});
const hitN=(wx,wy)=>{for(let i=sc.nodes.length-1;i>=0;i--){const n=sc.nodes[i];if(wx>=n.x&&wx<=n.x+n.width&&wy>=n.y&&wy<=n.y+n.height)return n;}return null;};
function hitE(wx,wy){
	const tol=7/cam.z;
	for(let i=sc.edges.length-1;i>=0;i--){const pts=sc.edges[i].points;for(let j=0;j<pts.length-1;j++){const a=pts[j],b=pts[j+1],dx=b.x-a.x,dy=b.y-a.y,l2=dx*dx+dy*dy,t=l2?clamp(((wx-a.x)*dx+(wy-a.y)*dy)/l2,0,1):0;if(Math.hypot(wx-(a.x+t*dx),wy-(a.y+t*dy))<=tol)return sc.edges[i];}}
	return null;
}
const hideSide=()=>{const s=$('#er-side');if(s)s.hidden=true;};
function selectNode(key){const s=new Set([key]);for(const e of sc.edges){if(e.sourceKey===key)s.add(e.targetKey);if(e.targetKey===key)s.add(e.sourceKey);}setSel(key,-1,s);showNode(key);reqRender();}
const focusNode=(key)=>{const n=sc.byKey.get(key);if(n){fitBox({minX:n.x-100,minY:n.y-80,width:n.width+200,height:n.height+160},40,true);selectNode(key);}};
const drillDown=(key)=>reqScope({...S.scope,kind:'selection',label:key,seeds:[key],hops:S.scope.hops>0?S.scope.hops:1});
function bindCanvas(){
	if(!cvs)return;let mode=null,dragN=null,lx=0,ly=0,x0=0,y0=0,moved=false;
	const ae=(el,ev,fn,o)=>el.addEventListener(ev,fn,o);
	const pt=(e)=>{const r=crect();return[e.clientX-r.left,e.clientY-r.top];};
	ae(cvs,'wheel',(e)=>{e.preventDefault();const[sx,sy]=pt(e);zoomAt(sx,sy,e.deltaY<0?1.12:1/1.12);},{passive:false});
	ae(cvs,'pointerdown',(e)=>{if(e.button!==0||!sc.nodes.length)return;const[sx,sy]=pt(e),w=toW(sx,sy);lx=sx;ly=sy;x0=sx;y0=sy;moved=false;const n=hitN(w.x,w.y);if(n){mode='node';dragN=n;}else{mode='pan';dragN=null;cvs.classList.add('is-panning');}cvs.setPointerCapture(e.pointerId);});
	ae(cvs,'pointermove',(e)=>{
		const[sx,sy]=pt(e);
		if(!mode){const w=toW(sx,sy);cvs.classList.toggle('is-pointer',Boolean(hitN(w.x,w.y)||hitE(w.x,w.y)));return;}
		const dx=sx-lx,dy=sy-ly;lx=sx;ly=sy;if(Math.hypot(sx-x0,sy-y0)>4)moved=true;
		if(mode==='pan'){cam.anim=null;cam.px+=dx;cam.py+=dy;reqRender();}
		else if(mode==='node'&&dragN&&moved){dragN.x+=dx/cam.z;dragN.y+=dy/cam.z;updInc(dragN.key);updBounds();reqRender();}
	});
	const end=(e)=>{
		if(!mode)return;const[sx,sy]=pt(e),m=mode,n=dragN;mode=null;dragN=null;cvs.classList.remove('is-panning');
		if(cvs.hasPointerCapture(e.pointerId))cvs.releasePointerCapture(e.pointerId);
		if(!moved){const w=toW(sx,sy);if(m==='node'&&n)selectNode(n.key);else{const ed=hitE(w.x,w.y);if(ed){setSel(null,ed.idx,null);showEdge(ed);reqRender();}else{setSel(null,-1,null);hideSide();reqRender();}}}
	};
	ae(cvs,'pointerup',end);ae(cvs,'pointercancel',end);
	ae(cvs,'dblclick',(e)=>{const[sx,sy]=pt(e),w=toW(sx,sy),n=hitN(w.x,w.y);if(n)drillDown(n.key);});
}
function setSideMeta(title,tp,nm,syn,src,pth){
	const side=$('#er-side');if(!side)return;side.hidden=false;
	txt('#er-side-title',title);txt('#er-side-type',tp);txt('#er-side-name',nm);
	txt('#er-side-synonym',syn||'—');txt('#er-side-source',src);txt('#er-side-path',pth||'—');
}
function showNode(key){
	const sn=sc.byKey.get(key);if(!sn)return;const er=sn.er;
	setSideMeta(er.synonym||er.name,er.objectType,er.name,er.synonym,er.sourceId,er.relativePath);
	renderEL('#er-side-out',S.sub.edges.filter((e)=>e.sourceKey===key),'targetKey');
	renderEL('#er-side-in',S.sub.edges.filter((e)=>e.targetKey===key),'sourceKey');
	const b=(id,fn)=>{const el=$(id);if(el)el.onclick=fn;};
	b('#er-side-open',()=>post('openObject',{key:er.key,sourceId:er.sourceId,relativePath:er.relativePath}));
	b('#er-side-focus',()=>focusNode(er.key));b('#er-side-drill',()=>drillDown(er.key));b('#er-side-add',()=>addSeed(er.key));b('#er-side-qb',()=>post('openInQueryBuilder',{key:er.key}));
}
function showEdge(e){
	setSideMeta(relLbl(e.kind),e.kind,`${e.sourceKey} → ${e.targetKey}`,e.cardinality,'',(e.via||[]).join('\n'));
	$('#er-side-out')?.replaceChildren();$('#er-side-in')?.replaceChildren();
	for(const id of['#er-side-open','#er-side-focus','#er-side-drill','#er-side-add','#er-side-qb']){const el=$(id);if(el)el.onclick=null;}
}
function renderEL(sel,edges,fld){
	const ul=$(sel);if(!ul)return;ul.replaceChildren();if(!edges.length){ul.append(mk('li','','—'));return;}
	for(const e of edges){
		const li=mk('li'),ok=e[fld],via=(e.via||[]).map(humanVia).filter(Boolean).slice(0,4);
		li.append(mk('span','',ok),mk('span','er-edge-kind',via.length?`${relLbl(e.kind)}: ${via.join(', ')}`:relLbl(e.kind)));
		li.addEventListener('click',()=>focusNode(ok));ul.append(li);
	}
}
const updHint=()=>{const cbs=qa('input[name="er-relation"]'),ch=cbs.filter((c)=>c.checked).length;txt('#er-filter-hint',!cbs.length||ch===cbs.length?'':`(${ch} из ${cbs.length})`);};
const scopeLbl=(s)=>s.kind==='object'?`объект: ${s.label}`:s.kind==='subsystem'?`подсистема: ${s.label}`:s.kind==='selection'?(s.seeds?.length?`конструктор: ${s.seeds.length} объектов`:'конструктор: пусто'):'весь граф';
function mkRelCb(k){
	const l=mk('label','er-filter-item'),cb=mk('input');cb.type='checkbox';cb.name='er-relation';cb.value=k;
	cb.addEventListener('change',()=>{const cbs=qa('input[name="er-relation"]');if(cbs.length)reqScope({...S.scope,relationKinds:cbs.filter((x)=>x.checked).length===cbs.length?null:cbs.filter((x)=>x.checked).map((x)=>x.value)});});
	const t=mk('span','er-filter-item-text',relLbl(k));t.title=k;l.append(cb,t,mk('span','er-filter-count'));return l;
}
function refreshUI(force){
	const hops=clamp(S.scope.hops|0,0,3);qa('.er-hops-btn').forEach((b)=>b.classList.toggle('er-hops-btn--active',Number(b.dataset.hops)===hops));
	const fs=$('#er-format');if(fs){fs.replaceChildren();for(const f of S.fmts){const o=mk('option','',f.toUpperCase());o.value=f;o.selected=f===S.fmt;fs.append(o);}}
	const box=$('#er-relation-checkboxes');
	if(box){
		if(force||!box.childElementCount){box.replaceChildren();const pl=new Set();for(const g of S.rGrp){box.append(mk('div','er-filter-group-header',g.label));for(const k of g.kinds){pl.add(k);box.append(mkRelCb(k));}}for(const k of Object.keys(S.rLbl))if(!pl.has(k))box.append(mkRelCb(k));}
		const en=S.scope.relationKinds===null?null:new Set(S.scope.relationKinds);
		qa('input[name="er-relation"]').forEach((cb)=>{cb.checked=en===null||en.has(cb.value);const c=cb.closest('label')?.querySelector('.er-filter-count'),n=S.cnts.get(cb.value);if(c)c.textContent=!n?'':n>CAP?`${CAP}+`:String(n);});
		updHint();
	}
	const row=$('#er-chips-row'),chips=$('#er-chips');
	if(row&&chips){
		const vis=S.scope.kind==='selection'&&S.scope.seeds.length>0;row.hidden=!vis;chips.replaceChildren();
		if(vis){const byK=new Map(S.cat.map((c)=>[c.key,c]));for(const k of S.scope.seeds){const ch=mk('span','er-chip');ch.title=byK.get(k)?.synonym||k;const rm=mk('button','er-chip-remove','×');rm.type='button';rm.title='Убрать';rm.addEventListener('click',(ev)=>{ev.stopPropagation();if(S.scope.kind==='selection')reqScope({...S.scope,seeds:S.scope.seeds.filter((x)=>x!==k)});});ch.append(mk('span','er-chip-text',k),rm);chips.append(ch);}}
	}
}
const addSeed=(k)=>{if(!S.scope.seeds.includes(k))reqScope({...S.scope,kind:'selection',hops:S.scope.kind==='selection'?S.scope.hops:0,seeds:[...(S.scope.kind==='selection'?S.scope.seeds:[]),k]});};
function reqScope(ns){S.scope=ns;refreshUI(false);txt('#er-scope-label',scopeLbl(ns));post('requestScope',{scope:ns});setStat('Обновление схемы…');}
function showEmp(m){const e=$('#er-empty');if(e){e.hidden=false;e.textContent=m;}if(cvs)cvs.style.opacity='0';}
function renderState(fit){
	const cnt=()=>txt('#er-counts',!S.ready?'':S.trunc?`${S.sub.nodes.length} объектов, ${S.sub.edges.length} связей (усечено из ${S.full})`:`${S.sub.nodes.length} объектов, ${S.sub.edges.length} связей`);
	if(!S.ready){sc.nodes=[];sc.edges=[];reqRender();showEmp('Загрузка метаданных…');cnt();return;}
	if(S.scope.kind==='selection'&&!S.scope.seeds.length){sc.nodes=[];sc.edges=[];reqRender();showEmp('Добавьте объекты через строку поиска.');cnt();return;}
	if(!S.sub.nodes.length){sc.nodes=[];sc.edges=[];reqRender();showEmp(S.trunc?`Слишком много объектов (${S.full}). Сузьте выборку.`:'Нет объектов.');cnt();return;}
	const e=$('#er-empty');if(e)e.hidden=true;if(cvs)cvs.style.opacity='1';rebuildScene();if(fit)fitBox(sc.bounds,40,false);cnt();
}
function hlFrag(tx,toks){
	const fr=D.createDocumentFragment(),act=toks.filter(Boolean);if(!act.length){fr.append(D.createTextNode(tx));return fr;}
	const re=new RegExp(`(${act.map((t)=>t.replaceAll(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')})`,'gi');let p=0,m;
	while((m=re.exec(tx))){if(m.index>p)fr.append(D.createTextNode(tx.slice(p,m.index)));fr.append(mk('span','er-combo-match',m[0]));p=m.index+m[0].length;}
	if(p<tx.length)fr.append(D.createTextNode(tx.slice(p)));return fr;
}
function renderCombo(q){
	const dd=$('#er-add-dropdown');if(!dd)return;
	const toks=q.trim().toLowerCase().split(/\s+/).filter(Boolean),out=[];
	for(const c of S.cat){const h=`${c.key} ${c.name} ${c.synonym}`.toLowerCase();if(!toks.length||toks.every((t)=>h.includes(t))){out.push(c);if(out.length>=CMAX)break;}}
	matches=out;actIdx=out.length?0:-1;const seeds=new Set(S.scope.kind==='selection'?S.scope.seeds:[]);dd.replaceChildren();
	if(!out.length)dd.append(mk('div','er-combo-empty',!S.ready?'Граф загружается…':!S.cat.length?'Каталог пуст.':'Ничего не найдено.'));
	else out.forEach((en,idx)=>{
		const dis=seeds.has(en.key),it=mk('div','er-combo-item'+(idx===actIdx?' is-active':'')+(dis?' is-disabled':''));if(dis)it.title='Уже на схеме';
		const k=mk('span','er-combo-item-key');k.title=en.key;k.append(hlFrag(S.lbl.showSynonym&&en.synonym?en.synonym:en.name,toks));
		const s=mk('span','er-combo-item-syn');s.append(hlFrag(en.objectType,toks));it.append(k,s);
		it.addEventListener('mousedown',(ev)=>{ev.preventDefault();if(dis)return;const inp=$('#er-add-input');if(inp){inp.value='';inp.focus();}dd.hidden=true;addSeed(en.key);});
		dd.append(it);
	});
	dd.hidden=false;
}
function exportCur(){
	if(!S.sub.nodes.length){setStat('Нечего экспортировать: схема пуста.');return;}
	if(S.fmt!=='png'){post('requestExport',{format:S.fmt,direction:S.dir});setStat(`Экспорт ${S.fmt.toUpperCase()} запрошен`);return;}
	try{
		const pad=32,b=sc.bounds,w=Math.max(1,b.width+pad*2),h=Math.max(1,b.height+pad*2),scale=Math.min(2,8192/Math.max(1,w),8192/Math.max(1,h));
		const off=mk('canvas');off.width=Math.max(1,Math.round(w*scale));off.height=Math.max(1,Math.round(h*scale));
		const oc=off.getContext('2d');if(!oc)throw new Error('2D context unavailable');
		drawScene(oc,w,h,scale,{z:1,px:-b.minX+pad,py:-b.minY+pad},false,true);
		const url=off.toDataURL('image/png'),i=url.indexOf(',');
		post('exportContent',{format:'png',fileExtension:'png',scopeLabel:S.scope.label||S.scope.kind,content:i>=0?url.slice(i+1):url,base64:true});setStat('Экспорт PNG отправлен');
	}catch(e){const m=e instanceof Error?e.message:String(e);setStat(`Ошибка экспорта: ${m}`);post('log',{level:'error',message:m});}
}
function bindToolbar(){
	qa('.er-hops-btn').forEach((b)=>b.addEventListener('click',()=>reqScope({...S.scope,hops:Number(b.dataset.hops||1)})));
	const r=(id,fn)=>on(id,'click',fn);
	r('#er-fit',()=>fitBox(sc.bounds,40,true));
	for(const[id,f]of[['#er-zoom-in',1.25],['#er-zoom-out',.8],['#er-zoom-reset',0]])r(id,()=>{const q=crect();zoomAt(q.width/2,q.height/2,f||1/cam.z);});
	on('#er-direction','change',(e)=>{S.dir=e.target.value==='TB'?'TB':'LR';post('relayout',{direction:S.dir,labelOptions:S.lbl});});
	r('#er-relayout',()=>post('relayout',{direction:S.dir,labelOptions:S.lbl}));
	r('#er-refresh',()=>{setLoad(true);setStat('Обновление графа…');post('refresh');});
	on('#er-format','change',(e)=>{S.fmt=e.target.value;post('setDefaultFormat',{format:S.fmt});});
	r('#er-export',exportCur);r('#er-add-object',()=>post('pickAndAddObject'));
	r('#er-clear-selection',()=>reqScope({...S.scope,kind:'selection',label:'',seeds:[]}));
	for(const[id,ch,rk]of[['#er-filter-all',true,null],['#er-filter-none',false,[]]])r(id,()=>{qa('input[name="er-relation"]').forEach((c)=>{c.checked=ch;});updHint();reqScope({...S.scope,relationKinds:rk});});
	r('#er-side-close',hideSide);
	r('#er-filter-toggle',()=>{const sb=$('#er-filter-sidebar'),b=$('#er-filter-toggle');if(sb){sb.hidden=!sb.hidden;b?.setAttribute('aria-expanded',String(!sb.hidden));}});
	r('#er-filter-close',()=>{const sb=$('#er-filter-sidebar');if(sb)sb.hidden=true;$('#er-filter-toggle')?.setAttribute('aria-expanded','false');});
	for(const[id,k]of[['#er-show-type','showType'],['#er-show-name','showName'],['#er-show-synonym','showSynonym']]){
		on(id,'change',(e)=>{S.lbl[k]=e.target.checked;for(const sn of sc.nodes)sn.label=fmtLbl(sn.er);const ps=[S.lbl.showType?'Тип':'',S.lbl.showName?'Имя':'',S.lbl.showSynonym?'Синоним':''].filter(Boolean);txt('#er-label-picker-btn',`${ps.length?ps.join('+'):'—'} ▾`);reqRender();});
	}
	const pb=$('#er-label-picker-btn'),pp=$('#er-label-picker-panel');
	pb?.addEventListener('click',()=>{if(pp){pp.hidden=!pp.hidden;pb.setAttribute('aria-expanded',String(!pp.hidden));}});
	D.addEventListener('click',(e)=>{
		const pk=$('#er-label-picker');if(pp&&!pp.hidden&&pk&&!pk.contains(e.target)){pp.hidden=true;pb?.setAttribute('aria-expanded','false');}
		if(!e.target?.closest?.('#er-add-combo')){const dd=$('#er-add-dropdown');if(dd)dd.hidden=true;}
	});
	const inp=$('#er-add-input'),dd=$('#er-add-dropdown');
	if(inp&&dd){
		inp.addEventListener('input',()=>renderCombo(inp.value));inp.addEventListener('focus',()=>renderCombo(inp.value));
		inp.addEventListener('keydown',(ev)=>{
			if(ev.key==='ArrowDown'||ev.key==='ArrowUp'){ev.preventDefault();if(!matches.length)return;actIdx=(actIdx+(ev.key==='ArrowDown'?1:-1)+matches.length)%matches.length;dd.querySelectorAll('.er-combo-item').forEach((el,i)=>{el.classList.toggle('is-active',i===actIdx);if(i===actIdx)el.scrollIntoView({block:'nearest'});});}
			else if(ev.key==='Enter'){ev.preventDefault();const en=matches[actIdx];if(en&&!(S.scope.kind==='selection'&&S.scope.seeds.includes(en.key))){inp.value='';dd.hidden=true;addSeed(en.key);}}
			else if(ev.key==='Escape')dd.hidden=true;
		});
	}
}
const updCnts=(edges,rst)=>{if(rst)S.cnts.clear();const m=new Map();for(const e of edges)m.set(e.kind,(m.get(e.kind)||0)+1);for(const[k,c]of m)S.cnts.set(k,c);};
function bindMessages(){
	window.addEventListener('message',(ev)=>{
		if(typeof ev.origin==='string'&&!ev.origin.startsWith('vscode-webview://'))return;
		const msg=ev.data;if(!msg||typeof msg!=='object'||typeof msg.type!=='string')return;
		if(msg.type==='agyThemeChanged'){
			const u=msg.uiTheme,ds=B.dataset;
			if(u){ds.agyStyle=u.visualStyle==='classic'?'classic':'agy-studio';ds.agyAccent=u.accentTheme==='amber-1c'?'amber-1c':'teal-indigo';if(u.colorThemeKind)ds.agyColorKind=u.colorThemeKind;else delete ds.agyColorKind;}
			th=readTheme();reqRender();return;
		}
		const p=msg.payload||{};
		const applySub=(rst)=>{S.sub=p.subgraph||{nodes:[],edges:[]};S.layout=p.layout||S.layout;S.scope=p.scope||S.scope;S.trunc=Boolean(p.truncated);S.full=p.fullNodeCount||0;if(p.catalog)S.cat=p.catalog;updCnts(S.sub.edges,rst);txt('#er-scope-label',scopeLbl(S.scope));};
		if(msg.type==='init'){
			S.fmts=p.availableFormats||S.fmts;S.fmt=p.defaultFormat||S.fmt;
			if(p.objectTypeLabels)S.tLbl=p.objectTypeLabels;if(p.relationLabels)S.rLbl=p.relationLabels;if(p.relationGroups)S.rGrp=p.relationGroups;if(p.typeAccents)S.tAcc=p.typeAccents;if(p.edgeAccents)S.eAcc=p.edgeAccents;
			applySub(true);S.ready=S.cat.length>0||S.sub.nodes.length>0;refreshUI(true);renderState(true);
			if(!S.ready){setLoad(true);setStat('Загрузка метаданных…');}
		}else if(msg.type==='loading'){setLoad(true);setStat(p.message||'Загрузка…');}
		else if(msg.type==='graphReady'||msg.type==='setSubgraph'){
			applySub(false);S.ready=true;setLoad(false);refreshUI(false);renderState(true);
			setStat(S.trunc?'Граф усечён по лимиту':msg.type==='graphReady'?'Граф загружен':'');
		}else if(msg.type==='loadError'){setLoad(false);showEmp(`Ошибка загрузки графа:\n${p.message||''}`);setStat('Ошибка загрузки');}
	});
}
function main(){
	th=readTheme();bindToolbar();bindCanvas();bindMessages();updZ();
	if(cvs&&typeof ResizeObserver==='function')new ResizeObserver(()=>reqRender()).observe(cvs);
	const obs=new MutationObserver(()=>{th=readTheme();reqRender();});
	obs.observe(D.documentElement,{attributes:true,attributeFilter:['style','class']});
	obs.observe(B,{attributes:true,attributeFilter:['class','data-vscode-theme-kind','data-vscode-theme-name']});
	post('ready');
}
if(D.readyState==='loading')D.addEventListener('DOMContentLoaded',main);else main();
})();
