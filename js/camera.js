// ═══════════════════════════════════════════════
// MÓDULO DE CÁMARA CON OVERLAY QUEMADO EN VIDEO
// Usa canvas para grabar video + overlay juntos
// ═══════════════════════════════════════════════

// Polyfill de CanvasRenderingContext2D.roundRect para iOS Safari < 15.4 y
// Chrome < 99, donde el método no existe y el overlay fallaría silenciosamente.
if (typeof CanvasRenderingContext2D !== 'undefined' &&
    !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function(x, y, w, h, r) {
    if (typeof r === 'number') r = [r, r, r, r];
    else if (Array.isArray(r)) {
      if (r.length === 1) r = [r[0], r[0], r[0], r[0]];
      else if (r.length === 2) r = [r[0], r[1], r[0], r[1]];
      else if (r.length === 3) r = [r[0], r[1], r[2], r[1]];
    } else r = [0, 0, 0, 0];
    // Limitar el radio a la mitad del lado más corto
    var max = Math.min(Math.abs(w), Math.abs(h)) / 2;
    r = r.map(function(v) { return Math.min(v, max); });
    this.moveTo(x + r[0], y);
    this.arcTo(x + w, y,     x + w, y + h, r[1]);
    this.arcTo(x + w, y + h, x,     y + h, r[2]);
    this.arcTo(x,     y + h, x,     y,     r[3]);
    this.arcTo(x,     y,     x + w, y,     r[0]);
    this.closePath();
    return this;
  };
}

var camStream = null;
var grabador = null;
var camChunks = [];
var camTimer = null;
var camSegundos = 0;
var camGrabando = false;
var camFacing = 'environment';
var camRelojTimer = null;
var camCpActual = null;
var animFrame = null;
var camSelloBlob = null; // foto-sello (frame con marca de agua) capturada al iniciar

var CAM_NOMBRES = {
  'desengano': 'El Desengaño',
  'querobabi': 'Querobabi',
  'cucapa': 'Cucapá',
  'centinela': 'El Centinela'
};

function log_cam(msg) { console.log('[GSPN-CAM]', msg); }

// Abrir cámara
function openCamera(cpId) {
  camCpActual = cpId;
  camGrabando = false;
  camChunks = [];

  document.getElementById('cam-modal').style.display = 'flex';

  var ptEl = document.getElementById('ov-point');
  var clEl = document.getElementById('ov-client');
  if (ptEl) ptEl.textContent = CAM_NOMBRES[cpId] || cpId;
  if (clEl) clEl.textContent = (window.viajeData && window.viajeData.cliente) ? 'Cliente: ' + window.viajeData.cliente : '';

  var badge = document.getElementById('ov-rec');
  if (badge) badge.style.display = 'none';

  camResetBtn();
  camIniciarReloj();

  if (camStream) {
    camStream.getTracks().forEach(function(t) { t.stop(); });
    camStream = null;
  }

  navigator.mediaDevices.getUserMedia({
    video: { facingMode: camFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: true
  }).then(function(s) {
    camStream = s;
    var vid = document.getElementById('cam-video');
    if (vid) { vid.srcObject = s; vid.play(); }
    log_cam('Cámara iniciada OK');
  }).catch(function(err) {
    showToast('No se pudo acceder a la cámara: ' + err.message);
    closeCamera();
  });
}

// Cerrar cámara
function closeCamera() {
  if (camGrabando) camPararGrabacion(false);
  clearInterval(camRelojTimer);
  clearInterval(camTimer);
  if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
  if (camStream) {
    camStream.getTracks().forEach(function(t) { t.stop(); });
    camStream = null;
  }
  var vid = document.getElementById('cam-video');
  if (vid) vid.srcObject = null;
  document.getElementById('cam-modal').style.display = 'none';
}

// Voltear cámara
function flipCamera() {
  camFacing = camFacing === 'environment' ? 'user' : 'environment';
  if (camStream) {
    camStream.getTracks().forEach(function(t) { t.stop(); });
    camStream = null;
  }
  navigator.mediaDevices.getUserMedia({
    video: { facingMode: camFacing },
    audio: true
  }).then(function(s) {
    camStream = s;
    var vid = document.getElementById('cam-video');
    if (vid) { vid.srcObject = s; vid.play(); }
  }).catch(function(err) {
    showToast('Error al voltear: ' + err.message);
  });
}

// Reloj overlay
function camIniciarReloj() {
  clearInterval(camRelojTimer);
  camRelojTimer = setInterval(function() {
    var now = new Date();
    var el = document.getElementById('ov-datetime');
    if (el) el.textContent = now.toLocaleDateString('es-MX') + '  ' + now.toLocaleTimeString('es-MX');
  }, 1000);
}

// Reset botón
function camResetBtn() {
  var btn = document.getElementById('btn-rec');
  if (!btn) return;
  btn.textContent = '⏺';
  btn.style.background = '#f00';
  btn.style.border = '4px solid #fff';
}

// Toggle grabar/parar
function toggleRec() {
  if (!camGrabando) {
    camIniciarGrabacion();
  } else {
    camPararGrabacion(true);
  }
}

// Detectar mime type
function camGetMime() {
  var tipos = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
  for (var i = 0; i < tipos.length; i++) {
    if (MediaRecorder.isTypeSupported(tipos[i])) return tipos[i];
  }
  return '';
}

// Dibujar frame en canvas con overlay quemado
function dibujarFrame(canvas, ctx, vid, cpId, cliente) {
  if (!vid || vid.readyState < 2) return;
  var w = canvas.width;
  var h = canvas.height;

  // 1. Dibujar video
  ctx.drawImage(vid, 0, 0, w, h);

  // 2. Gradiente superior (fondo del overlay)
  var gradTop = ctx.createLinearGradient(0, 0, 0, h * 0.25);
  gradTop.addColorStop(0, 'rgba(0,0,0,0.75)');
  gradTop.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradTop;
  ctx.fillRect(0, 0, w, h * 0.25);

  // 3. Gradiente inferior (fondo botones)
  var gradBot = ctx.createLinearGradient(0, h * 0.75, 0, h);
  gradBot.addColorStop(0, 'rgba(0,0,0,0)');
  gradBot.addColorStop(1, 'rgba(0,0,0,0.75)');
  ctx.fillStyle = gradBot;
  ctx.fillRect(0, h * 0.75, w, h * 0.25);

  var pad = w * 0.025;
  var now = new Date();

  // 4. Caja blanca del logo GSPN
  var logoX = pad;
  var logoY = pad;
  var logoW = w * 0.18;
  var logoH = h * 0.1;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(logoX, logoY, logoW, logoH, 4);
  ctx.fill();

  // Texto GSPN
  ctx.fillStyle = '#0a1628';
  ctx.font = 'bold ' + (w * 0.035) + 'px Arial';
  ctx.fillText('GSPN', logoX + logoW * 0.1, logoY + logoH * 0.55);
  ctx.font = (w * 0.012) + 'px Arial';
  ctx.fillStyle = '#444444';
  ctx.fillText('SEG. PRIVADA DEL NOROESTE', logoX + logoW * 0.06, logoY + logoH * 0.85);

  // 5. Fecha y hora
  var textX = logoX + logoW + pad * 0.8;
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold ' + (w * 0.028) + 'px Arial';
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur = 4;
  ctx.fillText(
    now.toLocaleDateString('es-MX', {day:'2-digit', month:'2-digit', year:'numeric'}) + 
    '  ' + now.toLocaleTimeString('es-MX'),
    textX, logoY + logoH * 0.45
  );

  // 6. Punto de revisión
  ctx.fillStyle = '#c8a84b';
  ctx.font = 'bold ' + (w * 0.022) + 'px Arial';
  ctx.fillText(CAM_NOMBRES[cpId] || cpId, textX, logoY + logoH * 0.85);

  // 7. Cliente
  if (cliente) {
    ctx.fillStyle = '#cccccc';
    ctx.font = (w * 0.018) + 'px Arial';
    ctx.fillText('Cliente: ' + cliente, textX, logoY + logoH * 1.25);
  }

  // 8. Badge REC (solo si está grabando)
  if (camGrabando) {
    var recX = w - pad - w * 0.15;
    var recY = pad;
    var recW = w * 0.14;
    var recH = h * 0.06;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.beginPath();
    ctx.roundRect(recX, recY, recW, recH, 20);
    ctx.fill();

    // Punto rojo parpadeante
    var blink = Math.floor(Date.now() / 500) % 2 === 0;
    if (blink) {
      ctx.fillStyle = '#ff0000';
      ctx.beginPath();
      ctx.arc(recX + recW * 0.2, recY + recH * 0.5, recH * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }

    // Texto REC + tiempo
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold ' + (w * 0.022) + 'px Arial';
    ctx.shadowBlur = 0;
    var m = Math.floor(camSegundos / 60);
    var s = camSegundos % 60;
    ctx.fillText('REC ' + m + ':' + (s < 10 ? '0' : '') + s, recX + recW * 0.32, recY + recH * 0.68);
  }

  ctx.shadowBlur = 0;
}

// Captura una foto-sello (frame actual con marca de agua quemada) como evidencia
// del inicio del servicio. Se guarda el blob en camSelloBlob para entregarlo al detener.
function camCapturarSello(cpId, cliente) {
  var vid = document.getElementById('cam-video');
  if (!vid) return;

  function hacer() {
    var vt = camStream ? camStream.getVideoTracks()[0] : null;
    var settings = vt ? vt.getSettings() : { width: 1280, height: 720 };
    var W = settings.width || 1280;
    var H = settings.height || 720;

    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');
    // camGrabando es false en este punto → dibujarFrame NO pinta el badge REC
    dibujarFrame(canvas, ctx, vid, cpId, cliente);

    canvas.toBlob(function(blob) {
      camSelloBlob = blob || null;
      if (blob) log_cam('Foto-sello capturada (' + Math.round(blob.size/1024) + ' KB)');
    }, 'image/jpeg', 0.9);
  }

  if (vid.readyState >= 2) hacer();
  else requestAnimationFrame(hacer);
}

// Iniciar grabación: video CRUDO de la cámara (ligero, sin canvas) + foto-sello al inicio
function camIniciarGrabacion() {
  if (!camStream) { showToast('Espera a que la cámara inicie'); return; }

  camChunks = [];
  camSelloBlob = null;
  camSegundos = 0;

  var cpId = camCpActual;
  var cliente = (window.viajeData && window.viajeData.cliente) ? window.viajeData.cliente : '';

  // 1. Capturar foto-sello con marca de agua (evidencia del arranque)
  camCapturarSello(cpId, cliente);

  // 2. Grabar el stream CRUDO de la cámara directamente. Sin canvas ni
  //    requestAnimationFrame → usa codificación por hardware, ligero para grabaciones
  //    largas (~1 h) y no se congela cuando la pantalla pasa a segundo plano.
  var mime = camGetMime();
  try {
    grabador = mime ? new MediaRecorder(camStream, { mimeType: mime }) : new MediaRecorder(camStream);
  } catch(e) {
    try { grabador = new MediaRecorder(camStream); }
    catch(e2) { showToast('Grabación no soportada'); return; }
  }

  grabador.ondataavailable = function(e) {
    if (e.data && e.data.size > 0) camChunks.push(e.data);
  };
  grabador.onstop = camGuardarVideo;
  grabador.onerror = function() {
    showToast('Error durante la grabación');
    camGrabando = false;
    camResetBtn();
  };

  grabador.start(1000);
  camGrabando = true;

  var btn = document.getElementById('btn-rec');
  if (btn) {
    btn.textContent = '⏹';
    btn.style.background = '#111';
    btn.style.border = '4px solid #f00';
  }

  var badge = document.getElementById('ov-rec');
  if (badge) badge.style.display = 'flex';

  camTimer = setInterval(function() {
    camSegundos++;
    var m = Math.floor(camSegundos / 60);
    var s = camSegundos % 60;
    var el = document.getElementById('ov-rec-time');
    if (el) el.textContent = m + ':' + (s < 10 ? '0' : '') + s;
  }, 1000);

  showToast('🔴 Grabando — sello de evidencia capturado al inicio');
}

// Parar grabación
function camPararGrabacion(guardar) {
  clearInterval(camTimer);
  camGrabando = false;
  if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }

  var badge = document.getElementById('ov-rec');
  if (badge) badge.style.display = 'none';
  camResetBtn();

  if (grabador && grabador.state !== 'inactive') {
    if (!guardar) {
      grabador.ondataavailable = function() {};
      grabador.onstop = function() {};
    }
    grabador.stop();
  } else {
    if (guardar) camGuardarVideo();
  }
}

// Guardar un blob como archivo: descarga en Android/escritorio; abrir en pestaña en iOS
function camGuardarArchivo(blob, fname, msgOk) {
  if (!blob) return;
  var url = URL.createObjectURL(blob);
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (isIOS) {
    var tab = window.open(url, '_blank');
    if (!tab) showToast('Activa ventanas emergentes para guardar el archivo');
    else showToast('📥 Mantén presionado para guardar: ' + fname);
    setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
  } else {
    var a = document.createElement('a');
    a.href = url; a.download = fname;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 8000);
    if (msgOk) showToast(msgOk);
  }
}

// Guardar video crudo + foto-sello con marca de agua al detener la grabación
function camGuardarVideo() {
  var ahora = new Date();
  var cpCorto = { 'desengano':'ElDesengano', 'querobabi':'Querobabi', 'cucapa':'Cucapa', 'centinela':'ElCentinela' };
  var corto = cpCorto[camCpActual] || camCpActual;
  var ts = ahora.toISOString().slice(0,19).replace(/[:.]/g,'-');
  var selloName = 'GSPN_SELLO_' + corto + '_' + ts + '.jpg';

  // Sin datos de video: rescatar al menos el sello si se capturó
  if (!camChunks || camChunks.length === 0) {
    showToast('No se grabaron datos de video');
    if (camSelloBlob) camGuardarArchivo(camSelloBlob, selloName, '📸 Sello guardado');
    camSelloBlob = null;
    setTimeout(function() { closeCamera(); }, 500);
    return;
  }

  var mimeType = (grabador && grabador.mimeType) ? grabador.mimeType : 'video/webm';
  var ext = mimeType.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
  var blob = new Blob(camChunks, { type: mimeType });
  var fname = 'GSPN_' + corto + '_' + ts + '.' + ext;

  // 1. Video crudo (entregable principal)
  camGuardarArchivo(blob, fname, '✅ Video guardado: ' + fname);
  // 2. Foto-sello con marca de agua (evidencia del inicio)
  if (camSelloBlob) camGuardarArchivo(camSelloBlob, selloName, '📸 Sello con marca guardado');

  // Registrar en lista
  if (!window.videoLists) window.videoLists = {};
  if (!window.videoLists[camCpActual]) window.videoLists[camCpActual] = [];
  var etiqueta = ahora.toLocaleString('es-MX') + ' — ' + (CAM_NOMBRES[camCpActual] || camCpActual);
  window.videoLists[camCpActual].push(etiqueta);
  if (videoLists && videoLists[camCpActual] !== undefined) {
    videoLists[camCpActual].push(etiqueta);
  }

  var vl = document.getElementById('vl-' + camCpActual);
  if (vl) {
    var d = document.createElement('div');
    d.className = 'vid-item';
    d.textContent = '📹 ' + etiqueta + (camSelloBlob ? '  📸 sello' : '');
    vl.appendChild(d);
  }

  camSelloBlob = null;
  setTimeout(function() { closeCamera(); }, 500);
}