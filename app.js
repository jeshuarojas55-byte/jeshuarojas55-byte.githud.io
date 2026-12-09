(function(){
'use strict';
/* ============================================================
   PORTAL ESCOLAR CBTIS 213 (BETA)
   - Perfiles separados: Alumno (inscripción, sesión, consulta) y
     Docente (panel de gestión).
   - Conectado a FastAPI + MongoDB local via JWT cuando hay sesión.
   ============================================================ */
var $=function(s,r){return (r||document).querySelector(s)};
var $$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function pad(n){return n<10?'0'+n:''+n}

/* ---------- Catálogos (EDITA ESTO con el plan de estudios real) ---------- */
var CATALOGO_BASE=['Matemáticas','Lengua y comunicación','Inglés','Ciencias experimentales','Ciencias sociales','Cultura digital','Formación profesional'];
var CATALOGO={};
var DOCS=[
  {k:'acta',n:'Acta de nacimiento',d:'Copia certificada',req:true},
  {k:'curp',n:'CURP',d:'Formato actualizado',req:true},
  {k:'domicilio',n:'Comprobante de domicilio',d:'No mayor a 3 meses',req:true},
  {k:'certificado',n:'Certificado o boleta del grado anterior',d:'Solo si viene de otra escuela',req:false},
  {k:'cartilla',n:'Cartilla de vacunación',d:'Opcional',req:false}
];
var TIPOS={aviso:'Aviso',boleta:'Calificaciones',documento:'Documento',evento:'Evento'};
var TRI=['1.er parcial','2.º parcial','3.er parcial'];
var MESES=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
var ALFABETO='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
var ALUMNO_VIEWS=['inicio','registro','login','panel','boletas','documentos','avisos','privacidad'];
var SESION_VIEWS=['panel','boletas','documentos','avisos'];
var DOCENTE_VIEWS=['docente-login','escuela','privacidad'];

/* ---------- Estado ---------- */
var S={perfil:null,docente:false,docMail:'',misIds:[],uid:null,canTeach:true,local:false,ready:false,view:'inicio',
  raw:{alumnos:[],docs:[],decisiones:[],revisiones:[]},alumnos:[],docs:[],avisos:[],calif:[],bitacora:[],leidos:{},got:{},
  sel:null,tri:null,triAl:null,filtro:'todos',etab:'sol',assets:null,downloads:null,prefsDoc:null,busy:{},intentos:0,bloqueo:0,bitWatch:false};
var store=null;
var API='https://jeshuarojas55-byte-githud-io.onrender.com';

/* ---------- Utilidades y JWT ---------- */
function ss(k,v){try{if(v===undefined)return sessionStorage.getItem(k)||'';if(v===null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,v)}catch(e){}return ''}
function getToken(){return ss('portal-token')}
function setToken(tok){ss('portal-token',tok?tok:null)}
function authHeaders(extra){
  var h=Object.assign({'Content-Type':'application/json'},extra||{});
  var tok=getToken();
  if(tok)h['Authorization']='Bearer '+tok;
  return h;
}
function fmtFecha(iso){var d=new Date(iso);if(isNaN(d))return '';var t=new Date();
  if(d.toDateString()===t.toDateString())return 'Hoy';
  if(d.toDateString()===new Date(t.getTime()-864e5).toDateString())return 'Ayer';
  return d.getDate()+' '+MESES[d.getMonth()]}
function ymd(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function hoy(){return ymd(new Date())}
function enDias(n){var d=new Date();d.setDate(d.getDate()+n);return ymd(d)}
function slug(s){return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'')}
function toast(m){var t=$('#toast');if(!t)return;t.textContent=m;t.classList.add('show');clearTimeout(toast.h);toast.h=setTimeout(function(){t.classList.remove('show')},3600)}
function errMsg(e){var c=e&&e.code;
  if(c==='grande')return 'El archivo pesa más de 5 MB.';
  if(c==='tipo')return 'Usa un PDF o una imagen (JPG o PNG).';
  if(c==='ocupado')return 'Otro docente está asignando matrículas. Intenta de nuevo en unos segundos.';
  if(c===401)return 'Tu sesión expiró o no has iniciado sesión.';
  if(c===403||c==='invalid_argument')return 'Tu cuenta no tiene permiso para guardar esto.';
  if(c===409)return 'Ya existe una inscripción con esa CURP.';
  if(c==='quota_exceeded'||c==='too_large')return 'Se alcanzó el límite de almacenamiento.';
  if(c===429||c==='resource_exhausted'||c==='rate_limited')return 'Demasiadas acciones seguidas. Espera un momento.';
  return (e&&e.message)||'No se pudo guardar. Intenta de nuevo.'}
async function run(fn,ok){try{await fn();if(ok)toast(ok);return true}catch(e){toast(errMsg(e));return false}}
function una(key,fn,ok){if(S.busy[key])return Promise.resolve(false);S.busy[key]=true;return run(fn,ok).then(function(r){delete S.busy[key];return r})}

/* ---------- Claves de acceso ---------- */
function aleatorio(n){
  var out='',buf=new Uint8Array(n);
  try{crypto.getRandomValues(buf)}catch(e){for(var i=0;i<n;i++)buf[i]=Math.floor(Math.random()*256)}
  for(var j=0;j<n;j++)out+=ALFABETO[buf[j]%ALFABETO.length];
  return out;
}
function fmtClave(c){return c.slice(0,4)+'-'+c.slice(4)}

/* ---------- Almacenamiento (API FastAPI + MongoDB local) ---------- */
function makeApi(){
  var subs={};
  function llamar(ruta,op){
    op=op||{};
    var headers=authHeaders(op.headers);
    if(op.isFormData)delete headers['Content-Type'];
    return fetch(API+ruta,{
      method:op.method||'GET',
      headers:headers,
      body:op.isFormData?op.body:(op.body!==undefined?JSON.stringify(op.body):undefined)
    }).then(async function(r){
      if(r.status===401){
        setToken(null);
        S.misIds=[];
        ss('portal-alumnos',null);
      }
      var data=null;
      try{data=await r.json()}catch(e){}
      if(!r.ok){
        var err=new Error((data&&(data.detail||data.mensaje))||('Error HTTP '+r.status));
        err.status=r.status;
        err.code=r.status;
        throw err;
      }
      return data;
    });
  }
  function cargar(c){
    if(!getToken())return Promise.resolve([]);
    return llamar('/api/'+c).then(function(rows){
      (subs[c]||[]).forEach(function(f){f(rows)});
      return rows;
    });
  }
  return {
    newId:function(){return 'l'+Date.now().toString(36)+Math.random().toString(36).slice(2,6)},
    set:function(c,id,d){return llamar('/api/'+c+'/'+encodeURIComponent(id),{method:'PUT',body:d}).then(function(){return cargar(c)})},
    update:function(c,id,d){return llamar('/api/'+c+'/'+encodeURIComponent(id),{method:'PATCH',body:d}).then(function(){return cargar(c)})},
    del:function(c,id){return llamar('/api/'+c+'/'+encodeURIComponent(id),{method:'DELETE'}).then(function(){return cargar(c)})},
    watch:function(c,cb,err){
      (subs[c]=subs[c]||[]).push(cb);
      if(getToken())cargar(c).catch(err||function(){});
      var t=setInterval(function(){if(getToken())cargar(c).catch(function(){})},5000);
      return function(){clearInterval(t)};
    },
    nextNumero:function(min){return llamar('/api/contador/siguiente?min='+encodeURIComponent(min)).then(function(r){return r.n})}
  };
}

function cap(n){
  try{if(window.claude&&window.claude.use){
    return Promise.race([window.claude.use(n),new Promise(function(r){setTimeout(function(){r(null)},10000)})]).catch(function(){return null});
  }}catch(e){}
  return Promise.resolve(null);
}

/* ---------- Datos derivados ---------- */
function rebuild(){
  var dec={},rev={};
  S.raw.decisiones.forEach(function(d){dec[d.id]=d});
  S.raw.revisiones.forEach(function(r){rev[r.id]=r});
  S.alumnos=S.raw.alumnos.map(function(a){
    var d=dec[a.id]||{};
    return Object.assign({},a,{
      estado:d.estado||a.estado||'pendiente',
      matricula:d.matricula||a.matricula||'',
      grupo:d.grupo||a.grupo||'',
      motivo:d.motivo||a.motivo||''
    });
  });
  S.docs=S.raw.docs.map(function(d){
    var r=rev[d.id],vigente=r&&r.docFecha===d.fecha;
    return Object.assign({},d,{
      estado:vigente?r.estado:(d.estado||'rev'),
      motivo:vigente?(r.motivo||''):(d.motivo||'')
    });
  });
}
function nombreAl(a){return (a.nombre||'')+' '+(a.apellidos||'')}
function byFechaDesc(a,b){return String(b.fecha||'').localeCompare(String(a.fecha||''))}
function misAlumnos(){return S.alumnos.filter(function(a){return S.misIds.indexOf(a.id)>=0}).sort(function(a,b){return String(a.creado||'').localeCompare(String(b.creado||''))})}
function alumnoSel(){var m=misAlumnos();if(!m.length)return null;
  var f=m.filter(function(a){return a.id===S.sel})[0];if(!f){f=m[0];S.sel=f.id}return f}
function alumnoPorId(id){return S.alumnos.filter(function(a){return a.id===id})[0]}
function docDe(aid,k){return S.docs.filter(function(d){return d.alumnoId===aid&&d.tipo===k})[0]}
function docsFaltantes(aid){return DOCS.filter(function(x){var d=docDe(aid,x.k);return x.req&&(!d||d.estado==='bad')})}
function califDe(aid,t){return S.calif.filter(function(c){return c.alumnoId===aid&&Number(c.trimestre)===Number(t)})[0]}
function ultimoTri(aid){for(var t=2;t>=0;t--){if(califDe(aid,t))return t}return null}
function semestreDe(g){var m=String(g||'').match(/(\d)/);return m?parseInt(m[1],10):1}
function asignaturasDe(a){return CATALOGO[semestreDe(a.grado)]||CATALOGO_BASE}
function resumen(a,c){
  var asigs=asignaturasDe(a),ev=0,rep=0,suma=0;
  asigs.forEach(function(m){var n=c.notas&&c.notas[slug(m)];if(typeof n==='number'){ev++;suma+=n;if(n<6)rep++}});
  return {total:asigs.length,evaluadas:ev,reprobadas:rep,faltan:asigs.length-ev,prom:ev?suma/ev:null};
}
function visible(av){if(S.perfil==='docente')return true;
  if(!av.alumnoId)return true;
  return S.misIds.indexOf(av.alumnoId)>=0}
function avisosPara(){return S.avisos.filter(visible).sort(byFechaDesc)}
function sinLeer(){return avisosPara().filter(function(a){return !S.leidos[a.id]}).length}
function estadoTxt(a){
  if(a.estado==='inscrito')return 'Inscrito · matrícula '+a.matricula;
  if(a.estado==='rechazado')return 'Inscripción no aceptada';
  return 'Inscripción en revisión'}
function empty(t,p,btn){return '<div class="card empty"><h3>'+esc(t)+'</h3><p>'+esc(p)+'</p>'+(btn||'')+'</div>'}
function pill(c,t){return '<span class="pill '+c+'">'+esc(t)+'</span>'}
function docHref(d){
  if(d.assetId&&/^[0-9a-f]{32}$/.test(d.assetId))return '/_blob/'+d.assetId;
  if(S.local&&/^blob:/.test(d.localUrl||''))return d.localUrl;
  return '';
}
function docLink(d){var h=docHref(d);
  return h?'<a class="link-doc" href="'+esc(h)+'" target="_blank" rel="noopener">'+esc(d.archivo)+'</a>':'<span class="link-doc">'+esc(d.archivo)+'</span>'}

/* ---------- Navegación y perfiles ---------- */
function drawNav(){
  var items,pend=S.alumnos.filter(function(a){return a.estado==='pendiente'}).length+S.docs.filter(function(d){return d.estado==='rev'}).length;
  if(S.perfil==='docente'){items=S.docente?[['escuela','Gestión académica',pend]]:[['docente-login','Acceso docente']]}
  else if(S.misIds.length){items=[['inicio','Inicio'],['panel','Resumen'],['boletas','Calificaciones'],['documentos','Documentos'],['avisos','Avisos',sinLeer()]]}
  else{items=[['inicio','Inicio'],['registro','Inscripción'],['login','Iniciar sesión']]}
  $('#nav').innerHTML=items.map(function(it){
    return '<a href="#'+it[0]+'"'+(S.view===it[0]?' aria-current="page"':'')+'>'+it[1]+(it[2]?' <span class="pill badge">'+it[2]+'</span>':'')+'</a>'}).join('');
}
function show(){
  var gate=!S.perfil;
  $('#v-portal').hidden=!gate;$('#main-header').hidden=gate;$('#main-wrap').hidden=gate;
  if(gate)return;
  var h=(location.hash||'').slice(1);
  var validas=S.perfil==='docente'?DOCENTE_VIEWS:ALUMNO_VIEWS;
  if(validas.indexOf(h)<0)h=S.perfil==='docente'?(S.docente?'escuela':'docente-login'):'inicio';
  if(S.perfil==='docente'){if(!S.docente&&h==='escuela')h='docente-login';if(S.docente&&h==='docente-login')h='escuela'}
  else if(SESION_VIEWS.indexOf(h)>=0&&!S.misIds.length)h='login';
  S.view=h;
  $$('.view').forEach(function(v){v.hidden=(v.id!=='v-'+h)});
  $('#brand-link').setAttribute('href',S.perfil==='docente'?(S.docente?'#escuela':'#docente-login'):'#inicio');
  $('#brand-sub').textContent=S.perfil==='docente'?'Panel docente':'Portal del alumno';
  drawNav();
}
function route(){show();window.scrollTo(0,0);drawAll()}
window.addEventListener('hashchange',route);

function entrar(perfil){
  S.perfil=perfil;ss('portal-perfil',perfil);
  location.hash=perfil==='docente'?(S.docente?'#escuela':'#docente-login'):'#inicio';
  route();
}
function cerrarSesion(){
  setToken(null);
  S.docente=false;S.docMail='';S.misIds=[];
  ss('portal-docente',null);ss('portal-alumnos',null);
  location.hash=S.perfil==='docente'?'#docente-login':'#inicio';route();toast('Sesión cerrada');
}
document.addEventListener('click',function(e){
  var g=e.target.closest('[data-enter]');if(g){entrar(g.dataset.enter);return}
});
$('#switch-role').addEventListener('click',function(){
  setToken(null);
  S.perfil=null;S.docente=false;S.docMail='';S.misIds=[];
  ss('portal-perfil',null);ss('portal-docente',null);ss('portal-alumnos',null);
  history.replaceState(null,'',location.pathname+location.search);route();
});
$('#doc-logout').addEventListener('click',cerrarSesion);
$('#logout-btn').addEventListener('click',cerrarSesion);
$('#doc-cancel').addEventListener('click',function(){$('#switch-role').click()});

/* ---------- Dibujo de pantallas ---------- */
var raf=0;
function later(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;drawAll()})}
function drawAll(){
  if(!S.perfil){show();return}
  show();drawHeader();drawAccess();drawLogin();drawCal();drawPanel();drawBoletas();drawDocs();drawAvisos();
  if(S.perfil==='docente'&&S.docente)drawEscuela();
}
function drawHeader(){
  var sesion=S.perfil==='docente'?S.docente:S.misIds.length>0,n;
  if(S.perfil==='docente')n=S.docente?(S.docMail||'Docente'):'Sin sesión';
  else{var m=misAlumnos();n=m.length?(m.length>1?m.length+' alumnos':m[0].nombre):'Sin sesión'}
  $('#who-name').textContent=n;
  $('#av').textContent=(sesion?n:'?').trim().slice(0,2).toUpperCase();
  $('#doc-logout').hidden=!sesion;
  $('#foot-mode').textContent=S.local?'Modo de prueba local: los datos no se guardan':'Conectado a Python (FastAPI) + MongoDB local';
}

/* Inicio del alumno */
function drawAccess(){
  var box=$('#access'),m=misAlumnos();
  if(!S.ready){box.innerHTML='<p class="muted">Cargando…</p>';return}
  if(!m.length){
    box.innerHTML='<h3>Consulta tu trámite</h3><p class="muted" style="margin:6px 0 16px">Si ya te inscribiste, entra con tu folio o matrícula y la clave que recibiste.</p><a class="btn" href="#login">Iniciar sesión</a>'+(S.local?'<p class="notice">Modo de prueba local: los datos viven solo en esta ventana.</p>':'');
    return;
  }
  box.innerHTML='<h3>Tus alumnos</h3><div style="margin-top:6px">'+m.map(function(a){
    return '<div class="item"><div><b>'+esc(nombreAl(a))+'</b><small>'+esc(estadoTxt(a))+'</small></div><button class="btn alt sm" type="button" data-go="'+esc(a.id)+'">Ver resumen</button></div>'}).join('')+'</div>';
}
$('#access').addEventListener('click',function(e){var b=e.target.closest('[data-go]');if(!b)return;S.sel=b.dataset.go;location.hash='#panel';drawAll()});

/* Inicio de sesión del alumno via /api/login + /api/yo */
function drawLogin(){
  var m=misAlumnos(),on=m.length>0;
  $('#session-banner').hidden=!on;$('#login-form').hidden=on;
  if(on){$('#session-title').textContent='Sesión activa';$('#session-desc').textContent=m.map(nombreAl).join(', ')}
}
async function consultarPerfilActual(){
  var res=await fetch(API+'/api/yo',{method:'GET',headers:authHeaders()});
  if(!res.ok)throw new Error('No se pudo obtener el perfil');
  return await res.json();
}
$('#login-form').addEventListener('submit',async function(e){
  e.preventDefault();
  if(!S.ready){toast('Espera un momento: se están cargando los datos.');return}
  if(Date.now()<S.bloqueo){toast('Demasiados intentos. Espera un minuto.');return}
  var id=$('#login-id').value.trim(),clave=$('#login-pass').value;
  if(!id||!clave){toast('Escribe tu matrícula, folio o correo y tu clave.');return}

  try{
    var resp=await fetch(API+'/api/login',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:id,clave:clave})
    });
    var data=await resp.json().catch(function(){return {}});
    if(!resp.ok||!data.token){
      S.intentos++;if(S.intentos>=5){S.bloqueo=Date.now()+60000;S.intentos=0}
      toast(data.detail||'Los datos de acceso no son correctos.');return;
    }
    setToken(data.token);
    S.intentos=0;
    var perfil=await consultarPerfilActual();
    var aid=perfil.id||data.alumnoId;
    S.misIds=aid?[aid]:[];S.sel=S.misIds[0]||null;
    ss('portal-alumnos',JSON.stringify(S.misIds));
    ['alumnos','docs','decisiones','revisiones','avisos','calif'].forEach(function(c){
      fetch(API+'/api/'+c,{headers:authHeaders()}).then(function(r){return r.ok?r.json():[]}).then(function(rows){
        if(S.raw[c])S.raw[c]=rows||[];else S[c]=rows||[];
        rebuild();later();
      }).catch(function(){});
    });
    $('#login-pass').value='';
    location.hash='#panel';route();toast('Sesión iniciada');
  }catch(err){
    toast('No se pudo conectar con el servidor de Python.');
  }
});

/* Acceso docente via /api/docente/login */
$('#docente-login-form').addEventListener('submit',async function(e){
  e.preventDefault();
  var mail=$('#doc-mail').value.trim().toLowerCase(),pass=$('#doc-pass').value;
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)){toast('Escribe un correo válido.');return}
  if(pass.length<4){toast('La contraseña debe tener al menos 4 caracteres.');return}

  try{
    var resp=await fetch(API+'https://jeshuarojas55-byte-githud-io.onrender.com',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({correo:mail,password:pass})
    });
    var data=await resp.json().catch(function(){return {}});
    if(!resp.ok||!data.token){
      toast(data.detail||'Credenciales de docente incorrectas.');
      return;
    }

    setToken(data.token);
    S.canTeach=true;
    S.docente=true;
    S.docMail=data.correo||mail;
    ss('portal-docente',S.docMail);
    $('#doc-pass').value='';

    ['alumnos','docs','decisiones','revisiones','avisos','calif','bitacora'].forEach(function(c){
      fetch(API+'/api/'+c,{headers:authHeaders()}).then(function(r){return r.ok?r.json():[]}).then(function(rows){
        if(c==='bitacora')S.bitacora=rows||[];
        else if(S.raw[c])S.raw[c]=rows||[];
        else S[c]=rows||[];
        rebuild();
        later();
      }).catch(function(){});
    });

    vigilarBitacora();
    await bitacora('Inicio de sesión docente','',S.docMail);
    location.hash='#escuela';
    route();
    toast('Sesión docente iniciada');
  }catch(_err){
    toast('No se pudo conectar con el servidor de Python.');
  }
});

/* Próximas fechas */
function drawCal(){
  var evs=S.avisos.filter(function(a){return a.fechaEvento&&a.fechaEvento>=hoy()&&visible(a)}).sort(function(a,b){return a.fechaEvento.localeCompare(b.fechaEvento)}).slice(0,5);
  $('#cal-list').innerHTML=evs.length?evs.map(function(a){var p=a.fechaEvento.split('-');
    return '<li><div class="d"><span>'+MESES[parseInt(p[1],10)-1]+'</span>'+parseInt(p[2],10)+'</div><div><b>'+esc(a.titulo)+'</b><p class="muted">'+esc(a.texto)+'</p></div></li>'}).join('')
    :'<li class="none"><p class="muted">Todavía no hay fechas publicadas.</p></li>';
}
function selectorHTML(){
  var m=misAlumnos();if(m.length<2)return '';
  var a=alumnoSel();
  return '<div class="sel-bar"><label for="alsel-x">Alumno</label><select class="alsel" id="alsel-x">'+m.map(function(x){return '<option value="'+esc(x.id)+'"'+(a&&a.id===x.id?' selected':'')+'>'+esc(nombreAl(x))+'</option>'}).join('')+'</select></div>';
}
document.addEventListener('change',function(e){if(e.target.classList.contains('alsel')){S.sel=e.target.value;drawAll()}});

/* Resumen */
function drawPanel(){
  var box=$('#panel-body');
  if(!S.ready){box.innerHTML='<p class="muted">Cargando…</p>';return}
  var a=alumnoSel();
  if(!a){box.innerHTML=empty('Inicia sesión para ver tu resumen','Entra con tu folio o matrícula y tu clave de acceso.','<a class="btn" href="#login">Iniciar sesión</a>');return}
  var ban='';
  if(a.estado==='inscrito')ban='<div class="banner b-ok"><div><b>Inscrito</b><span>Matrícula '+esc(a.matricula)+' · '+esc(a.grado)+' grupo '+esc(a.grupo)+'</span></div></div>';
  else if(a.estado==='rechazado')ban='<div class="banner b-bad"><div><b>Inscripción no aceptada</b><span>Motivo: '+esc(a.motivo||'sin especificar')+'</span></div><a class="btn alt sm" href="#registro">Volver a inscribir</a></div>';
  else ban='<div class="banner b-pen"><div><b>Inscripción en revisión</b><span>Folio '+esc(a.folio)+'. El plantel revisará los datos y te avisará aquí.</span></div></div>';
  var falt=docsFaltantes(a.id),todo='';
  falt.forEach(function(x){var d=docDe(a.id,x.k);
    todo+='<li><span>'+(d&&d.estado==='bad'?'Volver a subir: '+esc(x.n)+(d.motivo?' ('+esc(d.motivo)+')':''):'Subir: '+esc(x.n))+'</span><a class="btn sm" href="#documentos">Subir</a></li>'});
  var nu=sinLeer();if(nu)todo+='<li><span>Leer '+nu+' aviso'+(nu>1?'s':'')+' nuevo'+(nu>1?'s':'')+'</span><a class="btn alt sm" href="#avisos">Ver avisos</a></li>';
  var t=ultimoTri(a.id),c=t==null?null:califDe(a.id,t),r=c?resumen(a,c):null;
  var av=avisosPara().filter(function(x){return !x.alumnoId||x.alumnoId===a.id}).slice(0,3);
  var bars=c?asignaturasDe(a).map(function(m){var g=c.notas&&c.notas[slug(m)];if(typeof g!=='number')return '';
    return '<div class="bar"><span>'+esc(m)+'</span><div class="tr"><i class="'+(g<8?'low':'')+'" style="width:'+Math.round(g*10)+'%"></i></div><b>'+g.toFixed(1)+'</b></div>'}).join(''):'';
  box.innerHTML=selectorHTML()+ban+
    '<div class="card ficha"><div class="avatar big" aria-hidden="true">'+esc(((a.nombre||'?')[0]||'')+((a.apellidos||'')[0]||'')).toUpperCase()+'</div><div><h3 style="font-size:1.35rem">'+esc(nombreAl(a))+'</h3><dl>'+
      '<div><dt>Semestre y grupo</dt><dd>'+esc(a.grado)+(a.grupo?' '+esc(a.grupo):'')+'</dd></div>'+
      '<div><dt>Matrícula</dt><dd>'+esc(a.matricula||'Pendiente')+'</dd></div>'+
      '<div><dt>Turno</dt><dd>'+esc(a.turno)+'</dd></div>'+
      '<div><dt>Folio</dt><dd>'+esc(a.folio)+'</dd></div></dl></div></div>'+
    '<div class="card todo"><h3>Lo que necesitas hacer</h3>'+(todo?'<ul>'+todo+'</ul>':'<p style="margin-top:8px">Estás al corriente. No tienes pendientes.</p>')+'</div>'+
    '<div class="stats">'+
      '<div class="card stat"><b>'+(r&&r.prom!=null?r.prom.toFixed(1):'–')+'</b><span>'+(t==null?'Sin calificaciones publicadas':'Promedio del '+TRI[t]+(r.faltan?' (incompleto)':''))+'</span></div>'+
      '<div class="card stat"><b>'+(c?c.faltas:'–')+'</b><span>Faltas'+(t==null?'':' en el '+TRI[t])+'</span></div>'+
      '<div class="card stat"><b>'+falt.length+'</b><span>Documentos por entregar</span></div></div>'+
    '<div class="cols"><div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><h3>Últimos avisos</h3><a href="#avisos" style="font-size:.85rem">Ver todos</a></div><div class="list" style="margin-top:8px">'+(av.length?av.map(noteHTML).join(''):'<p class="muted" style="padding:12px 0">Sin avisos por ahora.</p>')+'</div></div>'+
    '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><h3>Calificaciones</h3><a href="#boletas" style="font-size:.85rem">Ver detalle</a></div><div class="bars">'+(bars||'<p class="muted">El plantel aún no publica calificaciones.</p>')+'</div></div></div>';
}

/* Calificaciones */
function drawBoletas(){
  var box=$('#bol-body');
  if(!S.ready){box.innerHTML='<p class="muted">Cargando…</p>';return}
  var a=alumnoSel();
  if(!a){$('#seg').hidden=true;$('#bol-who').textContent='Calificaciones';box.innerHTML=empty('Inicia sesión para ver tus calificaciones','Entra con tu folio o matrícula y tu clave de acceso.','<a class="btn" href="#login">Iniciar sesión</a>');return}
  $('#seg').hidden=false;
  $('#bol-who').textContent=nombreAl(a)+(a.grupo?' · '+a.grado+' '+a.grupo:'');
  if(S.tri==null||S.triAl!==a.id){var u=ultimoTri(a.id);S.tri=u==null?0:u;S.triAl=a.id}
  $$('#seg button').forEach(function(b){b.setAttribute('aria-pressed',Number(b.dataset.t)===S.tri?'true':'false')});
  var c=califDe(a.id,S.tri),h=selectorHTML();
  if(!c){box.innerHTML=h+empty('Sin calificaciones publicadas','El plantel aún no publica las calificaciones del '+TRI[S.tri]+'. Te llegará un aviso cuando estén listas.');return}
  var r=resumen(a,c),global='';
  if(r.reprobadas)global=pill('p-bad',r.reprobadas+' asignatura'+(r.reprobadas>1?'s':'')+' reprobada'+(r.reprobadas>1?'s':''));
  else if(r.faltan)global=pill('p-pen','Captura incompleta');
  else global=pill('p-ok','Aprobado');
  h+='<div class="card"><div class="tablewrap"><table><thead><tr><th>Asignatura</th><th class="n">Calificación</th><th>Estado</th></tr></thead><tbody>'+
    asignaturasDe(a).map(function(m){var g=c.notas&&c.notas[slug(m)],has=typeof g==='number';
      return '<tr><td><b>'+esc(m)+'</b></td><td class="n">'+(has?'<b>'+g.toFixed(1)+'</b>':'–')+'</td><td>'+(has?(g>=6?pill('p-ok','Aprobada'):pill('p-bad','Reprobada')):pill('p-pen','Sin evaluar'))+'</td></tr>'}).join('')+
    '</tbody><tfoot><tr><td>Promedio'+(r.faltan?' (de '+r.evaluadas+' de '+r.total+' asignaturas)':'')+'</td><td class="n">'+(r.prom==null?'–':r.prom.toFixed(1))+'</td><td>'+global+'</td></tr><tr><td>Faltas del parcial</td><td class="n">'+c.faltas+'</td><td></td></tr></tfoot></table></div>'+
    (r.faltan?'<p class="obs muted">Faltan '+r.faltan+' asignatura'+(r.faltan>1?'s':'')+' por evaluar. El promedio se calcula solo con las evaluadas.</p>':'')+
    (c.obs?'<p class="obs"><b>Observación del docente:</b> <span class="muted">'+esc(c.obs)+'</span></p>':'')+
    (S.downloads?'<div style="margin-top:16px"><button class="btn" type="button" id="dl">Descargar calificaciones (CSV)</button></div>':'')+
    '</div><p class="sample">Las calificaciones van de 5 a 10 y se aprueba cada asignatura con 6 o más.</p>';
  box.innerHTML=h;
}
$('#seg').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;S.tri=Number(b.dataset.t);drawBoletas()});
$('#bol-body').addEventListener('click',function(e){
  if(!e.target.closest('#dl'))return;
  var a=alumnoSel(),c=a&&califDe(a.id,S.tri);if(!c||!S.downloads)return;
  var rows=[['Asignatura','Calificación']].concat(asignaturasDe(a).map(function(m){var g=c.notas&&c.notas[slug(m)];return [m,typeof g==='number'?g:'']}));
  var r=resumen(a,c);rows.push(['Promedio',r.prom==null?'':r.prom.toFixed(1)]);rows.push(['Faltas',c.faltas]);
  var csv='\uFEFF'+rows.map(function(x){return x.map(function(v){return '"'+String(v).replace(/"/g,'""')+'"'}).join(',')}).join('\n');
  S.downloads.save({filename:'calificaciones-'+(a.matricula||a.folio)+'-P'+(S.tri+1)+'.csv',data:csv}).then(function(){toast('Archivo guardado')}).catch(function(err){if(!err||err.code!=='declined')toast('No se pudo guardar el archivo')});
});

/* Documentos del alumno */
function drawDocs(){
  var box=$('#docs-body');
  if(!S.ready){box.innerHTML='<p class="muted">Cargando…</p>';return}
  var a=alumnoSel();
  if(!a){box.innerHTML=empty('Inicia sesión para ver tus documentos','Entra con tu folio o matrícula y tu clave de acceso.','<a class="btn" href="#login">Iniciar sesión</a>');return}
  var st={ok:['p-ok','Validado'],rev:['p-rev','En revisión'],bad:['p-bad','Rechazado']};
  var rows=DOCS.map(function(x){var d=docDe(a.id,x.k),s=d?st[d.estado]:null;
    var estado=s?pill(s[0],s[1])+(d.estado==='bad'&&d.motivo?'<span class="why">'+esc(d.motivo)+'</span>':''):(x.req?pill('p-pen','Pendiente'):pill('p-rev','Opcional'));
    var accion=(d&&d.estado==='ok')?'':'<label class="btn alt sm fbtn">'+(d?'Reemplazar':'Subir')+'<input type="file" accept=".pdf,image/*" data-up="'+x.k+'" aria-label="'+(d?'Reemplazar ':'Subir ')+esc(x.n)+'"></label>';
    return '<tr><td><b>'+esc(x.n)+'</b><small class="muted" style="display:block">'+esc(x.d)+'</small></td><td>'+(d?docLink(d):'<span class="muted">—</span>')+(d?'<small class="muted" style="display:block">'+fmtFecha(d.fecha)+'</small>':'')+'</td><td>'+estado+'</td><td>'+accion+'</td></tr>'}).join('');
  box.innerHTML=selectorHTML()+'<div class="card"><div class="tablewrap"><table><thead><tr><th>Documento</th><th>Archivo</th><th>Estado</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div></div>'+
    (!S.assets&&!S.local?'<p class="notice">En esta versión beta el plantel verá el nombre del archivo que envías, pero el archivo no se almacena para cuentas sin permiso de edición.</p>':'');
}
$('#docs-body').addEventListener('change',function(e){
  var inp=e.target.closest('[data-up]');if(!inp||!inp.files[0])return;
  var a=alumnoSel(),f=inp.files[0],k=inp.dataset.up;if(!a)return;
  una('up_'+a.id+k,function(){return subirArchivo(a.id,k,f)},'Archivo enviado a revisión');
});
async function subirArchivo(aid,tipo,file){
  if(file.size>5*1024*1024)throw {code:'grande'};
  if(!/^(application\/pdf|image\/(png|jpeg|gif|webp))$/.test(file.type))throw {code:'tipo'};
  var assetId='',localUrl='';
  if(S.assets){try{var r=await S.assets.upload(file);assetId=r.id}catch(e){assetId=''}}
  else if(S.local){try{localUrl=URL.createObjectURL(file)}catch(e){}}
  await store.set('docs',aid+'_'+tipo,{alumnoId:aid,tipo:tipo,archivo:file.name,assetId:assetId,localUrl:localUrl,fecha:new Date().toISOString(),tam:file.size});
}

/* Avisos */
function noteHTML(a){
  var read=!!S.leidos[a.id];
  return '<button type="button" class="note'+(read?' read':'')+'" data-id="'+esc(a.id)+'"><span class="dot" aria-hidden="true"></span><span><span class="tag t-'+esc(a.tipo)+'">'+esc(TIPOS[a.tipo]||'Aviso')+'</span><h3>'+esc(a.titulo)+'</h3><p>'+esc(a.texto)+(a.fechaEvento?' · Fecha: '+esc(a.fechaEvento.split('-').reverse().join('/')):'')+'</p></span><time>'+fmtFecha(a.fecha)+'</time></button>';
}
function drawAvisos(){
  var box=$('#avisos');
  if(!S.ready){box.innerHTML='<p class="muted" style="padding:12px">Cargando…</p>';return}
  if(!S.misIds.length){box.innerHTML='<p class="muted" style="padding:16px">Inicia sesión para ver tus avisos.</p>';return}
  var l=avisosPara().filter(function(a){return S.filtro==='todos'||a.tipo===S.filtro});
  box.innerHTML=l.length?l.map(noteHTML).join(''):'<p class="muted" style="padding:16px">'+(S.filtro==='todos'?'Todavía no tienes avisos. Cuando el plantel publique algo, lo verás aquí.':'No hay avisos de este tipo.')+'</p>';
}
function toggleLeido(id){
  if(S.leidos[id])delete S.leidos[id];else S.leidos[id]=true;
  guardarLeidos();drawAll();
}
var prefsP=Promise.resolve();
function guardarLeidos(){
  if(!S.prefsDoc)return;
  prefsP=prefsP.then(function(){return S.prefsDoc.set({leidos:S.leidos})}).catch(function(){});
}
document.addEventListener('click',function(e){var n=e.target.closest('.note');if(n)toggleLeido(n.dataset.id)});
$('#chips').addEventListener('click',function(e){var c=e.target.closest('.chip');if(!c)return;S.filtro=c.dataset.f;
  $$('.chip').forEach(function(x){x.setAttribute('aria-pressed',x===c?'true':'false')});drawAvisos()});
$('#readall').addEventListener('click',function(){avisosPara().forEach(function(a){S.leidos[a.id]=true});guardarLeidos();drawAll();toast('Todos los avisos marcados como leídos')});

/* ---------- Inscripción por pasos via POST /api/alumnos ---------- */
var step=0,fs=$$('#reg fieldset'),stepLis=$$('#steps li');
function showStep(n){
  step=n;
  fs.forEach(function(f,i){f.hidden=(i!==n)});
  stepLis.forEach(function(li,i){li.className=i===n?'on':(i<n?'done':'');li.firstChild.textContent=i<n?'✓':String(i+1)});
  $('#prev').hidden=n===0;$('#next').hidden=n===2;$('#send').hidden=n!==2;
}
function validStep(){
  var ok=true;
  $$('input,select,textarea',fs[step]).forEach(function(el){if(ok&&!el.checkValidity()){el.reportValidity();ok=false}});
  if(!ok)return false;
  if(step===0){
    var c=$('#curp').value.trim().toUpperCase();
    if(!/^[A-Z0-9]{18}$/.test(c)){toast('La CURP debe tener 18 letras y números.');$('#curp').focus();return false}
    if(new Date($('#nac').value)>new Date()){toast('La fecha de nacimiento no puede ser futura.');$('#nac').focus();return false}
    if(S.alumnos.some(function(a){return a.curp===c&&a.estado!=='rechazado'})){toast('Ya existe una inscripción activa con esa CURP.');$('#curp').focus();return false}
  }
  if(step===1){
    if($('#tel').value.replace(/\D/g,'').length!==10){toast('El teléfono debe tener 10 dígitos.');$('#tel').focus();return false}
    var et=$('#emt').value.trim();if(et&&et.replace(/\D/g,'').length!==10){toast('El teléfono de emergencia debe tener 10 dígitos.');$('#emt').focus();return false}
  }
  return true;
}
$('#next').addEventListener('click',function(){if(validStep())showStep(step+1)});
$('#prev').addEventListener('click',function(){showStep(step-1)});
$('#reg').addEventListener('submit',function(e){
  e.preventDefault();if(!validStep())return;
  var v=function(id){return $('#'+id).value.trim()};
  var btn=$('#send');btn.disabled=true;
  var payload={
    nombre:v('nom'),
    apellidos:v('ape'),
    nacimiento:v('nac'),
    curp:v('curp').toUpperCase(),
    grado:v('gr'),
    turno:v('tur'),
    procedencia:v('proc'),
    tutor:{
      nombre:v('tn'),
      parentesco:v('par'),
      tel:v('tel'),
      correo:v('mail'),
      domicilio:v('dom'),
      emNombre:v('emn'),
      emTel:v('emt')
    }
  };
  run(async function(){
    var res=await fetch(API+'/api/alumnos',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload)
    });
    var data=await res.json().catch(function(){return {}});
    if(!res.ok){
      var err=new Error(data.detail||'No se pudo registrar la inscripción.');
      err.code=res.status;
      throw err;
    }
    var id=data.id||'';
    if(id&&S.misIds.indexOf(id)<0)S.misIds.push(id);
    if(id)S.sel=id;
    ss('portal-alumnos',JSON.stringify(S.misIds));
    $('#folio').textContent=data.folio||'';
    $('#clave').textContent=data.clave?fmtClave(data.clave):'XXXX-XXXX';
    $('#reg').hidden=true;$('#steps').hidden=true;$('#regdone').hidden=false;
    drawAll();
  }).then(function(){btn.disabled=false});
});
$('#again').addEventListener('click',function(){$('#reg').reset();$('#reg').hidden=false;$('#steps').hidden=false;$('#regdone').hidden=true;$('#clave').textContent='XXXX-XXXX';showStep(0)});
showStep(0);

/* ---------- Panel docente ---------- */
function avisar(tipo,titulo,texto,aid,extra){
  extra=extra||{};
  var d={tipo:tipo,titulo:titulo,texto:texto,fecha:new Date().toISOString(),alumnoId:aid||''};
  if(extra.fechaEvento)d.fechaEvento=extra.fechaEvento;
  if(extra.demo)d.demo=true;
  return store.set('avisos',extra.id||store.newId('avisos'),d);
}
async function seguro(fn,msg){try{await fn()}catch(e){toast(msg)}}
function bitacora(accion,aid,detalle){
  if(!store||!S.docente||!getToken())return Promise.resolve();
  return store.set('bitacora',store.newId('bitacora'),{fecha:new Date().toISOString(),uid:S.uid||'',quien:S.docMail||'docente',accion:accion,alumnoId:aid||'',detalle:detalle||''}).catch(function(){});
}
function vigilarBitacora(){
  if(S.bitWatch||!store||!getToken())return;S.bitWatch=true;
  store.watch('bitacora',function(rows){S.bitacora=rows;later()},function(){});
}
function fillSelect(el,opts,keep){
  var cur=keep?el.value:'';
  el.innerHTML=opts.map(function(o){return '<option value="'+esc(o[0])+'">'+esc(o[1])+'</option>'}).join('');
  if(cur&&opts.some(function(o){return o[0]===cur}))el.value=cur;
}
function guardarEntradas(){
  var m={};$$('#sol-list [data-al],#dr-list [data-doc]').forEach(function(row){
    var k=row.dataset.al||row.dataset.doc;
    $$('input,select',row).forEach(function(el,i){m[k+'|'+i]=el.value})});return m}
function restaurarEntradas(m){
  $$('#sol-list [data-al],#dr-list [data-doc]').forEach(function(row){
    var k=row.dataset.al||row.dataset.doc;
    $$('input,select',row).forEach(function(el,i){if(m[k+'|'+i]!=null)el.value=m[k+'|'+i]})})}
function drawEscuela(){
  var pend=S.alumnos.filter(function(a){return a.estado==='pendiente'}).sort(function(a,b){return String(a.creado).localeCompare(String(b.creado))});
  var rev=S.docs.filter(function(d){return d.estado==='rev'});
  var ins=S.alumnos.filter(function(a){return a.estado==='inscrito'}).sort(function(a,b){return String(a.matricula).localeCompare(String(b.matricula))});
  var etiquetas={sol:'Solicitudes',doc:'Documentos',cal:'Calificaciones',avi:'Avisos',bit:'Bitácora',dat:'Datos de prueba'};
  $$('#etabs button').forEach(function(b){
    var t=b.dataset.t,n=t==='sol'?pend.length:(t==='doc'?rev.length:0);
    b.textContent=etiquetas[t]+(n?' ('+n+')':'');
    b.setAttribute('aria-pressed',t===S.etab?'true':'false');
  });
  $$('.etab').forEach(function(x){x.hidden=(x.id!=='e-'+S.etab)});
  var guardado=guardarEntradas();

  $('#sol-list').innerHTML=pend.length?pend.map(function(a){
    return '<div class="item" data-al="'+esc(a.id)+'"><div><b>'+esc(nombreAl(a))+'</b><small>'+esc(a.grado)+' · '+esc(a.turno)+' · Folio '+esc(a.folio)+'</small><small>Tutor: '+esc((a.tutor&&a.tutor.nombre)||'')+' ('+esc((a.tutor&&a.tutor.parentesco)||'')+') · '+esc((a.tutor&&a.tutor.tel)||'')+' · '+esc((a.tutor&&a.tutor.correo)||'')+'</small></div>'+
    '<div class="row-actions"><label class="sr" for="grp-'+esc(a.id)+'">Grupo</label><select class="mini-sel" id="grp-'+esc(a.id)+'"><option>A</option><option>B</option><option>C</option></select><button class="btn sm" type="button" data-act="aceptar">Aceptar</button></div>'+
    '<div class="row-actions wide"><input class="mot" aria-label="Motivo del rechazo" placeholder="Motivo si se rechaza" maxlength="160"><button class="btn alt sm" type="button" data-act="rechazar">Rechazar</button></div></div>'}).join('')
    :'<p class="muted" style="padding:14px 0">No hay solicitudes pendientes.</p>';

  $('#ins-body').innerHTML=ins.length?ins.map(function(a){
    var ok=DOCS.filter(function(x){var d=docDe(a.id,x.k);return x.req&&d&&d.estado==='ok'}).length;
    var t=ultimoTri(a.id),r=t==null?null:resumen(a,califDe(a.id,t));
    return '<tr data-al="'+esc(a.id)+'"><td>'+esc(a.matricula)+'</td><td><b>'+esc(nombreAl(a))+'</b></td><td>'+esc(a.grado)+' '+esc(a.grupo)+'</td><td>'+esc((a.tutor&&a.tutor.nombre)||'')+'</td><td class="n">'+ok+' de 3</td><td class="n">'+(r&&r.prom!=null?r.prom.toFixed(1):'–')+'</td><td><button class="btn alt sm" type="button" data-act="reset-clave">Nueva clave</button></td></tr>'}).join('')
    :'<tr><td colspan="7" class="muted">Aún no hay alumnos inscritos.</td></tr>';

  $('#dr-list').innerHTML=rev.length?rev.map(function(d){
    var a=alumnoPorId(d.alumnoId),x=DOCS.filter(function(z){return z.k===d.tipo})[0];
    return '<div class="item" data-doc="'+esc(d.id)+'"><div><b>'+esc(x?x.n:d.tipo)+'</b><small>'+esc(a?nombreAl(a):'Alumno')+' · '+docLink(d)+(!docHref(d)?' (solo nombre, sin archivo)':'')+'</small></div>'+
    '<div class="row-actions"><button class="btn sm" type="button" data-act="validar">Validar</button></div>'+
    '<div class="row-actions wide"><input class="mot" aria-label="Motivo del rechazo" placeholder="Motivo si se rechaza" maxlength="160"><button class="btn alt sm" type="button" data-act="rechazar-doc">Rechazar</button></div></div>'}).join('')
    :'<p class="muted" style="padding:14px 0">No hay documentos por revisar.</p>';
  restaurarEntradas(guardado);

  fillSelect($('#cf-al'),ins.length?ins.map(function(a){return [a.id,nombreAl(a)+' · '+a.matricula]}):[['','No hay alumnos inscritos']],true);
  fillSelect($('#av-dest'),[['','Todos los alumnos']].concat(ins.map(function(a){return [a.id,'Solo '+nombreAl(a)]})),true);

  var av=S.avisos.slice().sort(byFechaDesc);
  $('#av-list').innerHTML=av.length?av.map(function(a){
    var al=a.alumnoId?alumnoPorId(a.alumnoId):null,para=a.alumnoId?(al?nombreAl(al):'un alumno'):'todos los alumnos';
    return '<div class="item" data-av="'+esc(a.id)+'"><div><span class="tag t-'+esc(a.tipo)+'">'+esc(TIPOS[a.tipo]||'Aviso')+'</span><b style="display:block">'+esc(a.titulo)+'</b><small>Para '+esc(para)+' · '+fmtFecha(a.fecha)+'</small></div><button class="btn alt sm" type="button" data-act="borrar-aviso">Eliminar</button></div>'}).join('')
    :'<p class="muted" style="padding:14px 0">Todavía no hay avisos.</p>';

  var bit=S.bitacora.slice().sort(byFechaDesc).slice(0,60);
  $('#bit-list').innerHTML=bit.length?bit.map(function(b){var al=b.alumnoId?alumnoPorId(b.alumnoId):null;
    return '<tr><td style="white-space:nowrap">'+esc(new Date(b.fecha).toLocaleString('es-MX',{dateStyle:'short',timeStyle:'short'}))+'</td><td>'+esc(b.quien)+'</td><td>'+esc(b.accion)+'</td><td>'+(al?'<b>'+esc(nombreAl(al))+'</b> · ':'')+esc(b.detalle)+'</td></tr>'}).join('')
    :'<tr><td colspan="4" class="muted">Todavía no hay movimientos.</td></tr>';
}
$('#etabs').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;S.etab=b.dataset.t;drawEscuela();if(S.etab==='cal')buildGradeFields()});

$('#v-escuela').addEventListener('click',function(e){
  var b=e.target.closest('[data-act]');if(!b||!S.docente)return;
  var act=b.dataset.act,row=b.closest('[data-al],[data-doc],[data-av]');if(!row)return;
  var mot=$('.mot',row),motivo=mot?mot.value.trim():'';
  if(act==='aceptar'){
    var a=alumnoPorId(row.dataset.al),grupo=$('select',row).value;if(!a||a.estado!=='pendiente')return;
    una('dec_'+a.id,async function(){
      var min=Math.max.apply(null,[481].concat(S.alumnos.map(function(x){return parseInt(String(x.matricula||'').split('-')[1],10)||0})));
      var mat='26-'+String(await store.nextNumero(min)).padStart(4,'0');
      await store.set('decisiones',a.id,{estado:'inscrito',matricula:mat,grupo:grupo,motivo:'',fecha:new Date().toISOString(),demo:a.demo||false});
      await seguro(function(){return bitacora('Inscripción aceptada',a.id,'Matrícula '+mat+', grupo '+grupo)},'La inscripción se aceptó, pero no se pudo registrar en la bitácora.');
      await seguro(function(){return avisar('aviso','Inscripción aceptada',nombreAl(a)+' quedó inscrito en '+a.grado+', grupo '+grupo+'. Matrícula '+mat+'.',a.id,{id:'insc_'+a.id})},'La inscripción se aceptó, pero no se pudo enviar el aviso.');
    },'Inscripción aceptada');
  }
  if(act==='rechazar'){
    if(!motivo){toast('Escribe el motivo del rechazo.');if(mot)mot.focus();return}
    var al=alumnoPorId(row.dataset.al);if(!al||al.estado!=='pendiente')return;
    una('dec_'+al.id,async function(){
      await store.set('decisiones',al.id,{estado:'rechazado',matricula:'',grupo:'',motivo:motivo,fecha:new Date().toISOString(),demo:al.demo||false});
      await seguro(function(){return bitacora('Inscripción rechazada',al.id,motivo)},'Se rechazó, pero no se pudo registrar en la bitácora.');
      await seguro(function(){return avisar('aviso','Inscripción no aceptada','La inscripción de '+nombreAl(al)+' no fue aceptada. Motivo: '+motivo,al.id,{id:'insc_'+al.id})},'Se rechazó, pero no se pudo enviar el aviso.');
    },'Inscripción rechazada');
  }
  if(act==='validar'||act==='rechazar-doc'){
    var d=S.docs.filter(function(x){return x.id===row.dataset.doc})[0];if(!d)return;
    var x=DOCS.filter(function(z){return z.k===d.tipo})[0],nm=x?x.n:d.tipo,ok=act==='validar';
    if(!ok&&!motivo){toast('Escribe el motivo del rechazo.');if(mot)mot.focus();return}
    una('rev_'+d.id,async function(){
      await store.set('revisiones',d.id,{alumnoId:d.alumnoId,estado:ok?'ok':'bad',motivo:ok?'':motivo,docFecha:d.fecha,fecha:new Date().toISOString(),demo:d.demo||false});
      await seguro(function(){return bitacora(ok?'Documento validado':'Documento rechazado',d.alumnoId,nm+(ok?'':'. Motivo: '+motivo))},'Se guardó, pero no se pudo registrar en la bitácora.');
      await seguro(function(){return ok
        ?avisar('documento','Documento validado: '+nm,'El plantel validó este documento en el expediente.',d.alumnoId,{id:'doc_'+d.id})
        :avisar('documento','Documento rechazado: '+nm,'Súbelo de nuevo. Motivo: '+motivo,d.alumnoId,{id:'doc_'+d.id})},'Se guardó, pero no se pudo enviar el aviso.');
    },ok?'Documento validado':'Documento rechazado');
  }
  if(act==='reset-clave'){
    var an=alumnoPorId(row.dataset.al);if(!an)return;
    una('clave_'+an.id,async function(){
      var clave=aleatorio(8);
      await store.update('alumnos',an.id,{resetSolicitado:true});
      await seguro(function(){return bitacora('Clave de acceso restablecida',an.id,'')},'Se registró, pero no se pudo anotar en la bitácora.');
      var n=$('#clave-aviso');n.textContent='Clave sugerida para '+nombreAl(an)+': '+fmtClave(clave)+'. Configura el cambio de clave en el backend para aplicarla en MongoDB.';n.hidden=false;
    },'Acción registrada');
  }
  if(act==='borrar-aviso'){una('del_'+row.dataset.av,async function(){
    var av=S.avisos.filter(function(x){return x.id===row.dataset.av})[0];
    await store.del('avisos',row.dataset.av);
    await seguro(function(){return bitacora('Aviso eliminado','',av?av.titulo:'')},'Se eliminó, pero no se pudo registrar en la bitácora.');
  },'Aviso eliminado')}
});

/* Calificaciones */
function buildGradeFields(){
  var aid=$('#cf-al').value,t=parseInt($('#cf-tri').value,10),a=alumnoPorId(aid),c=aid?califDe(aid,t):null;
  $('#grade-fields').innerHTML=a?asignaturasDe(a).map(function(m,i){
    var g=c&&c.notas&&c.notas[slug(m)],val=typeof g==='number'?g:'';
    return '<div class="field"><label for="g'+i+'">'+esc(m)+'</label><input id="g'+i+'" data-k="'+esc(slug(m))+'" data-n="'+esc(m)+'" type="number" min="5" max="10" step="0.1" inputmode="decimal" placeholder="5 a 10" value="'+val+'"></div>'}).join(''):'';
  $('#cf-fal').value=c?c.faltas:'';$('#cf-obs').value=c?(c.obs||''):'';
  $('#cf-status').textContent=c?'Ya hay calificaciones de este parcial. Solo se cambian las asignaturas que captures; las demás se conservan.':'';
}
$('#cf-al').addEventListener('change',buildGradeFields);
$('#cf-tri').addEventListener('change',buildGradeFields);
$('#calform').addEventListener('submit',function(e){
  e.preventDefault();if(!S.docente)return;
  var aid=$('#cf-al').value,t=parseInt($('#cf-tri').value,10),a=alumnoPorId(aid);
  if(!a){toast('Primero acepta al menos una inscripción.');return}
  var notas={},bad=false,previo=califDe(aid,t),cambios=[];
  $$('#grade-fields input').forEach(function(inp){
    var raw=inp.value.trim().replace(',','.');if(raw==='')return;
    var n=parseFloat(raw);if(isNaN(n)||n<5||n>10){bad=true;inp.focus();return}
    n=Math.round(n*10)/10;notas[inp.dataset.k]=n;
    var antes=previo&&previo.notas?previo.notas[inp.dataset.k]:undefined;
    if(antes!==n)cambios.push(inp.dataset.n+': '+(typeof antes==='number'?antes+' → ':'')+n);
  });
  if(bad){toast('Las calificaciones deben estar entre 5 y 10.');return}
  if(!Object.keys(notas).length){toast('Captura al menos una calificación.');return}
  var fal=parseInt($('#cf-fal').value,10);if(isNaN(fal)||fal<0)fal=0;
  var doc={notas:notas,faltas:fal,obs:$('#cf-obs').value.trim(),fecha:new Date().toISOString()};
  una('calif_'+aid+'_'+t,async function(){
    if(previo)await store.update('calif',aid+'_'+t,doc);
    else await store.set('calif',aid+'_'+t,Object.assign({alumnoId:aid,trimestre:t},doc));
    await seguro(function(){return bitacora('Calificaciones publicadas',aid,TRI[t]+(cambios.length?' · '+cambios.join('; '):' · sin cambios en notas'))},'Se publicó, pero no se pudo registrar en la bitácora.');
    await seguro(function(){return avisar('boleta','Calificaciones del '+TRI[t]+' publicadas','Ya puedes consultar las calificaciones de '+nombreAl(a)+' en la sección Calificaciones.',aid,{id:'boleta_'+aid+'_'+t})},'Se publicó, pero no se pudo enviar el aviso.');
  },'Calificaciones publicadas');
});

/* Avisos del docente */
$('#av-tipo').addEventListener('change',function(){$('#av-fecha-w').hidden=($('#av-tipo').value!=='evento')});
$('#avform').addEventListener('submit',function(e){
  e.preventDefault();if(!S.docente)return;
  var tipo=$('#av-tipo').value,tit=$('#av-tit').value.trim(),txt=$('#av-txt').value.trim(),fe=$('#av-fecha').value,dest=$('#av-dest').value;
  if(!tit||!txt){toast('Escribe el título y el mensaje.');return}
  if(tipo==='evento'&&!fe){toast('Elige la fecha del evento.');return}
  una('avform',async function(){
    await avisar(tipo,tit,txt,dest,tipo==='evento'?{fechaEvento:fe}:{});
    await seguro(function(){return bitacora('Aviso enviado',dest,tit)},'Se envió, pero no se pudo registrar en la bitácora.');
    $('#av-tit').value='';$('#av-txt').value='';$('#av-fecha').value='';
  },'Aviso enviado');
});

/* Datos de prueba */
$('#seed').addEventListener('click',function(){
  if(!S.docente)return;
  una('seed',async function(){
    var iso=function(d){return new Date(Date.now()-864e5*d).toISOString()};
    var a='demo_mariana',p='demo_carlos';
    var tut={nombre:'Laura Hernández',parentesco:'Madre',tel:'5512345678',correo:'laura@ejemplo.mx',domicilio:'Calle Reforma 120, Centro',emNombre:'',emTel:''};
    await store.set('alumnos',a,{nombre:'Mariana',apellidos:'López Hernández',nacimiento:'2010-04-18',curp:'DEMO100418MDFPRR09',grado:'2.° semestre',turno:'Matutino',procedencia:'Secundaria Benito Juárez',tutor:tut,folio:'REG-2026-DEMO01',creado:iso(20),demo:true});
    await store.set('decisiones',a,{estado:'inscrito',matricula:'26-0482',grupo:'B',motivo:'',fecha:iso(19),demo:true});
    var fd=iso(10);
    var base=function(t,n){return {alumnoId:a,tipo:t,archivo:n,assetId:'',localUrl:'',fecha:fd,tam:0,demo:true}};
    await store.set('docs',a+'_acta',base('acta','acta_mariana.pdf'));
    await store.set('docs',a+'_curp',base('curp','curp_mariana.pdf'));
    await store.set('docs',a+'_certificado',base('certificado','certificado.jpg'));
    await store.set('docs',a+'_cartilla',base('cartilla','cartilla.jpg'));
    await store.set('revisiones',a+'_acta',{alumnoId:a,estado:'ok',motivo:'',docFecha:fd,fecha:iso(9),demo:true});
    await store.set('revisiones',a+'_curp',{alumnoId:a,estado:'ok',motivo:'',docFecha:fd,fecha:iso(9),demo:true});
    await store.set('revisiones',a+'_cartilla',{alumnoId:a,estado:'bad',motivo:'La foto salió borrosa',docFecha:fd,fecha:iso(5),demo:true});
    var n=function(v){var o={};CATALOGO_BASE.forEach(function(m,i){o[slug(m)]=v[i]});return o};
    await store.set('calif',a+'_0',{alumnoId:a,trimestre:0,notas:n([9,8,9,10,9,10,9]),faltas:3,obs:'Muy buen inicio de ciclo. Se recomienda reforzar la comprensión de lectura.',fecha:iso(30),demo:true});
    await store.set('calif',a+'_1',{alumnoId:a,trimestre:1,notas:n([9,9,5.5,8,9,10,10]),faltas:2,obs:'Debe regularizar Ciencias experimentales.',fecha:iso(2),demo:true});
    var av=function(k,tipo,t,x,dias,ex){return store.set('avisos','demo_'+k,Object.assign({tipo:tipo,titulo:t,texto:x,fecha:iso(dias),alumnoId:'',demo:true},ex||{}))};
    await av('a1','evento','Junta de padres de 2.° semestre','Auditorio, 17:30 h. Se entregarán observaciones del parcial.',0,{fechaEvento:enDias(12)});
    await av('a2','evento','Regreso a clases','Horario regular.',1,{fechaEvento:enDias(35)});
    await av('a3','aviso','Suspensión de clases por consejo técnico','El próximo lunes no habrá clases. Reanudamos el martes en horario normal.',3);
    await av('a4','boleta','Calificaciones del 2.º parcial publicadas','Ya puedes consultarlas en la sección Calificaciones.',2,{alumnoId:a});
    await av('a5','documento','Documento rechazado: Cartilla de vacunación','Súbelo de nuevo. Motivo: la foto salió borrosa.',5,{alumnoId:a});
    await store.set('alumnos',p,{nombre:'Carlos',apellidos:'Ramírez Soto',nacimiento:'2010-09-02',curp:'DEMO100902HDFMTR05',grado:'1.° semestre',turno:'Vespertino',procedencia:'Secundaria Emiliano Zapata',tutor:{nombre:'Jorge Ramírez',parentesco:'Padre',tel:'5598765432',correo:'jorge@ejemplo.mx',domicilio:'Av. Hidalgo 45, Norte',emNombre:'',emTel:''},folio:'REG-2026-DEMO02',creado:iso(0),demo:true});
  },'Datos de ejemplo cargados');
});
var unseedT=0;
$('#unseed').addEventListener('click',function(){
  if(!S.docente)return;
  var b=$('#unseed');
  if(!unseedT){b.textContent='Toca de nuevo para confirmar';unseedT=setTimeout(function(){unseedT=0;b.textContent='Borrar datos de ejemplo'},4000);return}
  clearTimeout(unseedT);unseedT=0;b.textContent='Borrar datos de ejemplo';
  una('unseed',async function(){
    var cols=[['alumnos',S.raw.alumnos],['decisiones',S.raw.decisiones],['docs',S.raw.docs],['revisiones',S.raw.revisiones],['avisos',S.avisos],['calif',S.calif]];
    for(var i=0;i<cols.length;i++){var rows=cols[i][1].filter(function(r){return r.demo});
      for(var j=0;j<rows.length;j++){await store.del(cols[i][0],rows[j].id)}}
  },'Datos de ejemplo borrados');
});

/* ---------- Arranque ---------- */
function netNote(t){var n=$('#net-note');if(!n)return;n.textContent=t;n.hidden=!t}
async function init(){
  var caps=await Promise.all([cap('user'),cap('db'),cap('assets'),cap('downloads')]);
  S.assets=caps[2];S.downloads=caps[3];
  S.uid='local';S.canTeach=true;store=makeApi();

  var perfil=ss('portal-perfil');
  if(perfil==='docente'||perfil==='alumno')S.perfil=perfil;
  if(S.perfil==='docente'&&ss('portal-docente')&&S.canTeach){S.docente=true;S.docMail=ss('portal-docente');vigilarBitacora()}
  if(S.perfil==='alumno'){try{S.misIds=JSON.parse(ss('portal-alumnos')||'[]')}catch(e){S.misIds=[]}}

  if(getToken()){
    try{
      var yo=await consultarPerfilActual();
      var aid=yo.id||yo._id;
      if(aid&&S.perfil==='alumno'){S.misIds=[aid];S.sel=aid;ss('portal-alumnos',JSON.stringify(S.misIds))}
    }catch(e){
      setToken(null);
      S.misIds=[];
      ss('portal-alumnos',null);
    }
  }

  var tmo=setTimeout(function(){if(!S.ready)netNote('Conectando con el servidor… los datos pueden tardar en aparecer o estar desactualizados.')},10000);
  var colecciones=['alumnos','docs','decisiones','revisiones','avisos','calif'];
  colecciones.forEach(function(c){
    store.watch(c,function(rows){
      if(S.raw[c])S.raw[c]=rows;else S[c]=rows;
      S.got[c]=true;rebuild();
      if(!S.ready&&Object.keys(S.got).length===colecciones.length){S.ready=true;clearTimeout(tmo);netNote('');S.misIds=S.misIds.filter(function(id){return !!alumnoPorId(id)});buildGradeFields()}
      later();
    },function(err){netNote('No se pudo leer la información ('+((err&&err.code)||'error')+'). Recarga la página.')});
  });

  if(!getToken()){
    S.ready=true;
    clearTimeout(tmo);
    netNote('');
  }

  route();
}
show();
init();
/* ---------- Chatbot de ayuda CBTIS 213 ---------- */
(function initChatbot(){
  var toggleBtn=$('#chat-toggle');
  var panel=$('#chat-panel');
  var closeBtn=$('#chat-close');
  var msgsBox=$('#chat-msgs');
  var form=$('#chat-form');
  var input=$('#chat-input');
  var quickBox=$('#chat-quick');
  if(!toggleBtn||!panel||!msgsBox||!form||!input)return;

  var openedOnce=false;

  function addMsg(autor,texto,enlaces){
    var div=document.createElement('div');
    div.className='chat-msg '+(autor==='user'?'user':'bot');
    var html='<p>'+esc(texto)+'</p>';
    if(enlaces&&enlaces.length){
      html+='<div class="chat-actions">'+enlaces.map(function(l){
        return '<a class="chat-link" href="'+esc(l.href)+'">'+esc(l.label)+'</a>';
      }).join('')+'</div>';
    }
    div.innerHTML=html;
    msgsBox.appendChild(div);
    msgsBox.scrollTop=msgsBox.scrollHeight;
  }

  function responder(textoRaw){
    var q=(textoRaw||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
    if(!q)return;

    if(S.perfil==='docente'&&!S.docente&&(q.indexOf('docente')>=0||q.indexOf('clave')>=0||q.indexOf('acceso')>=0||q.indexOf('login')>=0)){
      addMsg('bot','Para entrar al panel docente usa tu correo institucional y tu contraseña en el formulario de acceso docente. Si aún no tienes sesión, pide tus credenciales de acceso.',[{label:'Ir a acceso docente',href:'#docente-login'}]);
      return;
    }

    if(S.perfil==='docente'&&S.docente&&(q.indexOf('solicitud')>=0||q.indexOf('matricula')>=0||q.indexOf('calificacion')>=0||q.indexOf('aviso')>=0||q.indexOf('docente')>=0)){
      addMsg('bot','Desde Gestión Académica puedes aceptar/rechazar solicitudes y asignar matrícula, validar o rechazar documentos, capturar calificaciones por parcial y publicar avisos o eventos.',[{label:'Abrir gestión académica',href:'#escuela'}]);
      return;
    }

    if(q.indexOf('inscri')>=0||q.indexOf('registro')>=0||q.indexOf('nuevo ingreso')>=0||q.indexOf('curp')>=0){
      addMsg('bot','La inscripción se completa en 3 pasos: 1) Datos del alumno (incluyendo CURP de 18 caracteres), 2) Datos del tutor y 3) Documentación. Al terminar recibirás tu folio y clave de acceso.',[{label:'Ir a inscripción',href:'#registro'}]);
      return;
    }

    if(q.indexOf('doc')>=0||q.indexOf('acta')>=0||q.indexOf('domicilio')>=0||q.indexOf('pdf')>=0||q.indexOf('subir')>=0){
      addMsg('bot','Se solicitan acta de nacimiento, CURP y comprobante de domicilio (y certificado/boleta o cartilla según aplique) en formato PDF o imagen de hasta 5 MB.',[{label:'Ver documentos',href:'#documentos'}]);
      return;
    }

    if(q.indexOf('sesion')>=0||q.indexOf('login')>=0||q.indexOf('folio')>=0||q.indexOf('matricula')>=0||q.indexOf('clave')>=0){
      addMsg('bot','Para iniciar sesión como alumno, ingresa tu matrícula, folio (ej. REG-2026-...) o correo registrado junto con la clave de acceso que recibiste al inscribirte.',[{label:'Ir a iniciar sesión',href:'#login'}]);
      return;
    }

    if(q.indexOf('calif')>=0||q.indexOf('boleta')>=0||q.indexOf('parcial')>=0||q.indexOf('promedio')>=0){
      addMsg('bot','En Calificaciones puedes consultar tus notas por 1.er, 2.º o 3.er parcial, faltas y observaciones una vez que el plantel las publique.',[{label:'Ver calificaciones',href:'#boletas'}]);
      return;
    }

    if(q.indexOf('aviso')>=0||q.indexOf('fecha')>=0||q.indexOf('evento')>=0){
      addMsg('bot','Los avisos y fechas importantes publicados por el plantel aparecen en Inicio y en la sección Avisos, donde puedes filtrarlos y marcarlos como leídos.',[{label:'Ver avisos',href:'#avisos'}]);
      return;
    }

    addMsg('bot','Puedo orientarte sobre inscripción, documentos, inicio de sesión, calificaciones o avisos del CBTIS 213. ¿Qué necesitas consultar?',[
      {label:'Inscripción',href:'#registro'},
      {label:'Iniciar sesión',href:'#login'},
      {label:'Avisos',href:'#avisos'}
    ]);
  }

  function setOpen(open){
    panel.hidden=!open;
    toggleBtn.setAttribute('aria-expanded',open?'true':'false');
    if(open&&!openedOnce){
      openedOnce=true;
      addMsg('bot','Hola, soy el asistente del Portal Escolar CBTIS 213. Pregúntame sobre inscripción, documentos, acceso, calificaciones o avisos.');
    }
    if(open)input.focus();
  }

  toggleBtn.addEventListener('click',function(){setOpen(panel.hidden)});
  closeBtn.addEventListener('click',function(){setOpen(false)});

  if(quickBox){
    quickBox.addEventListener('click',function(e){
      var b=e.target.closest('[data-q]');
      if(!b)return;
      var etiquetas={
        inscripcion:'¿Cómo me inscribo?',
        documentos:'¿Qué documentos piden?',
        login:'¿Cómo inicio sesión?',
        calificaciones:'¿Dónde veo mis calificaciones?'
      };
      var txt=etiquetas[b.dataset.q]||b.textContent;
      setOpen(true);
      addMsg('user',txt);
      responder(txt);
    });
  }

  form.addEventListener('submit',function(e){
    e.preventDefault();
    var txt=input.value.trim();
    if(!txt)return;
    addMsg('user',txt);
    input.value='';
    responder(txt);
  });
})();
})();
