// IASC · herramienta del profesional (whiteboard «App psicólogo — mapa»).
// Login → Buzón (fichas recibidas, aviso al terminar un test) · Pacientes · Tests (convocatorias y enlaces con QR) · Info · Licencias.
// Los datos viven en Supabase (UE) con RLS: cada profesional solo ve lo suyo. La ficha se pinta con el mismo motor del test.
(function () {
  "use strict";
  var cfg = window.IASC_CONFIG;
  var raiz = document.getElementById("iasc");
  if (!cfg || !window.supabase || !window.IASC_ALMACEN) { raiz.innerHTML = '<div class="login"><h1>IASC</h1><p class="ko">Falta la configuración de Supabase (app/config.local.json) o el almacén cifrado.</p></div>'; return; }
  // La sesión del profesional (el token que da acceso a todas sus fichas) se guarda cifrada con IASC_ALMACEN
  // (Keystore en Android; IndexedDB con clave no exportable en el navegador), nunca en localStorage en claro.
  var almacenStorage = {
    getItem: function (k) { return window.IASC_ALMACEN.listo.then(function () { return window.IASC_ALMACEN.getItem(k); }); },
    setItem: function (k, v) { return window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.setItem(k, v); } catch (e) {} }); },
    removeItem: function (k) { return window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.removeItem(k); } catch (e) {} }); }
  };
  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, storageKey: "iasc-profesional", storage: almacenStorage } });

  // ---------- web y Android con el mismo código ----------
  // En Android (Capacitor) la página vive en https://localhost: los enlaces del test se construyen sobre la web
  // publicada, y descargas, Notification, navigator.share y window.print se sustituyen por los plugins nativos.
  var NATIVO = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  var PL = NATIVO ? (window.Capacitor.Plugins || {}) : {};
  var WEB_PUBLICA = "https://juanxunito.github.io/iasc-web/iasc/";
  var BASE = NATIVO ? WEB_PUBLICA : location.href;
  var PUEDE_COMPARTIR = NATIVO ? !!PL.Share : !!navigator.share;
  function aBase64(blob) { return new Promise(function (ok, ko) { var r = new FileReader(); r.onload = function () { ok(String(r.result).split(",")[1]); }; r.onerror = function () { ko(r.error); }; r.readAsDataURL(blob); }); }
  // Android: el archivo se escribe en la caché de la app (excluida de copias) y se abre la hoja de compartir del
  // sistema (guardar en Archivos/Drive, enviar por correo…). Cada exportación borra la anterior.
  function compartirArchivoNativo(nombre, contenido, tipo, titulo) {
    if (!PL.IascNativo || !PL.Share) { toast("Falta el plugin para exportar."); return Promise.resolve(); }
    return aBase64(typeof contenido === "string" ? new Blob([contenido], { type: tipo }) : contenido)
      .then(function (b64) { return PL.IascNativo.guardarCache({ nombre: nombre, base64: b64 }); })
      .then(function (r) { return PL.Share.share({ title: titulo || nombre, files: [r.uri], dialogTitle: titulo || "Guardar o enviar" }); })
      .catch(function (e) { var m = String((e && e.message) || e); if (!/cancel/i.test(m)) toast("No se pudo exportar: " + m); });
  }
  function avisoSistema(t) {
    if (NATIVO) {
      var LN = PL.LocalNotifications; if (!LN) return;
      LN.schedule({ notifications: [{ id: Math.floor(Date.now() % 2147483647), title: "IASC", body: t }] }).catch(function () {});
    } else if ("Notification" in window && Notification.permission === "granted") new Notification("IASC", { body: t });
  }
  function pedirPermisoAvisos() {
    if (NATIVO) { if (PL.LocalNotifications) PL.LocalNotifications.requestPermissions().catch(function () {}); }
    else if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  }

  // Test disponibles hoy en el motor (toda la batería del whiteboard).
  var DATOS = window.IASC_DATOS;
  var DISPONIBLES = DATOS.tests.map(function (t) { return { id: t.id, nombre: t.nombre, items: t.items.length }; });
  var TIPOS = {
    inicial: { nombre: "Valoración inicial", tests: ["mini-ipip", "phq-9", "gad-7"], texto: "Mini-IPIP + PHQ-9 + GAD-7 · unos 8 minutos" },
    completa: { nombre: "Batería completa", tests: DISPONIBLES.map(function (t) { return t.id; }), texto: "Todos los test disponibles (" + DISPONIBLES.length + ")." },
    sueltos: { nombre: "Test sueltos", tests: null, texto: "Eliges cuáles, p. ej. tras leer una ficha" }
  };

  var S = { claveBeta: false, usuario: null, nombre: "", vista: "buzon", pacientes: [], convocatorias: [], envios: [], citas: [], sel: null, msg: "", ultimoEnvio: 0, filtro: "", filtroPac: "", orden: "reciente", nuevoEnlace: null, agendaVista: "semana", semanaOffset: 0, prefillCita: null, tokenReservas: null, statDesde: "", statHasta: "", menuAbierto: false, tema: "oscuro", tamano: "pequeno", notifTest: true };
  var COLORES = { lavanda: "#6D55C9", naranja: "#FFB27A", lima: "#8CB32E", rosa: "#F4839A" };
  var ESTADOS_PAC = { en_curso: "En curso", fin_tratamiento: "Fin del tratamiento", en_pausa: "En pausa", abandono: "Abandono", otro: "Otro" };
  var GENEROS = { mujer: "Mujer", hombre: "Hombre", otro: "Otro", prefiere_no_decirlo: "Prefiere no decirlo" };
  window.IASC_ALMACEN.listo.then(function () { S.claveBeta = window.IASC_ALMACEN.getItem("iasc-clave-beta") === "1"; if (S.usuario) pintar(); });

  // ---------- tema (oscuro por defecto; "claro" o "según el sistema", guardado cifrado como el resto de preferencias) ----------
  var MEDIA_CLARO = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
  function aplicarTema() {
    var claro = S.tema === "claro" || (S.tema === "sistema" && MEDIA_CLARO && MEDIA_CLARO.matches);
    document.documentElement.classList.toggle("tema-claro", claro);
  }
  // Tamaño de visualización (Juan, 2026-11-28): pequeño por defecto (el 80 % de siempre), mediano y grande.
  var TAMANOS = ["pequeno", "mediano", "grande"];
  function aplicarTamano() {
    if (TAMANOS.indexOf(S.tamano) < 0) S.tamano = "pequeno";
    var h = document.documentElement; h.classList.remove("tam-mediano", "tam-grande");
    if (S.tamano !== "pequeno") h.classList.add("tam-" + S.tamano);
  }
  if (MEDIA_CLARO) MEDIA_CLARO.addEventListener("change", function () { if (S.tema === "sistema") aplicarTema(); });
  window.IASC_ALMACEN.listo.then(function () {
    S.tema = window.IASC_ALMACEN.getItem("iasc-tema") || "oscuro";
    S.notifTest = window.IASC_ALMACEN.getItem("iasc-notif-test") !== "0";
    S.lecturaAuto = window.IASC_ALMACEN.getItem("iasc-lectura-auto") !== "0";
    S.tamano = window.IASC_ALMACEN.getItem("iasc-tamano") || "pequeno";
    aplicarTema(); aplicarTamano();
  });

  // ---------- utilidades ----------
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fecha(t) { if (!t) return "—"; var d = new Date(t); return d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Madrid" }) + " " + d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }); }
  function sha256Hex(s) { return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)).then(function (d) { return Array.prototype.map.call(new Uint8Array(d), function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); }); }
  function token() { var a = crypto.getRandomValues(new Uint8Array(16)); return Array.prototype.map.call(a, function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); }
  function urlTest(tok) { return new URL("../test/?t=" + tok, BASE).href; }
  function urlReserva(tok) { return new URL("../reserva/?t=" + tok, BASE).href; }
  function estadoConv(c) { return c.revocada ? "revocada" : c.usada ? "usada" : new Date(c.caduca) < new Date() ? "caducada" : "abierta"; }
  function nombreTest(id) { var t = DISPONIBLES.filter(function (x) { return x.id === id; })[0]; return t ? t.nombre : id; }
  function paciente(id) { return S.pacientes.filter(function (p) { return p.id === id; })[0]; }
  // Recurrencia: más de una ficha recibida (sin IA, solo contar). Queda marcado en todas partes donde sale el paciente.
  function nFichas(id) { return S.envios.filter(function (e) { return e.paciente === id; }).length; }
  function esRecurrente(id) { return nFichas(id) > 1; }
  function puntoColor(p) {
    if (!p) return "";
    var c = p.color && COLORES[p.color];
    return '<span class="punto' + (esRecurrente(p.id) ? " recurrente" : "") + '"' + (c ? ' style="background:' + c + '"' : "") + ' title="' + (esRecurrente(p.id) ? "Recurrente" : "Nuevo") + (p.color ? " · color " + p.color : "") + '"></span>';
  }
  function nombrePac(id) { var p = paciente(id); return p ? p.nombre : null; }
  function toast(t) { var d = document.createElement("div"); d.className = "toast"; d.textContent = t; document.body.appendChild(d); setTimeout(function () { d.remove(); }, 5000); }
  function qrSvg(texto) { var q = qrcode(0, "M"); q.addData(texto); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
  function registroDe(e) { try { return JSON.parse(e.registro); } catch (x) { return null; } }
  function descargar(nombre, contenido, tipo) { if (NATIVO) return compartirArchivoNativo(nombre, contenido, tipo); var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([contenido], { type: tipo })); a.download = nombre; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
  function nombreArchivo(e, ext) { return (e.participante || "sin-nombre").replace(/[^A-Za-z0-9_-]/g, "") + "_test_" + new Date(e.recibido).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "_") + "." + ext; }

  // ---------- sesión ----------
  function entrar(usuario, clave) {
    var email = usuario.indexOf("@") >= 0 ? usuario : usuario.trim().toLowerCase() + "@iasc.local";
    return sb.auth.signInWithPassword({ email: email, password: "iasc:" + clave });   // Supabase pide 6+ caracteres: ver esquema-iasc.sql
  }
  function crearFilaProfesional(uid, nombre) {
    return sb.from("profesionales").insert({ usuario: uid, nombre: nombre }).select("nombre, token_reservas").single();
  }
  function arrancar() {
    sb.auth.getSession().then(function (r) {
      var ses = r.data && r.data.session;
      if (!ses) return pintarLogin();
      S.usuario = ses.user;
      return sb.from("profesionales").select("nombre, token_reservas").eq("usuario", ses.user.id).maybeSingle().then(function (p) {
        if (p.data) { S.nombre = p.data.nombre; S.tokenReservas = p.data.token_reservas; return cargar().then(function () { pintar(); vigilar(); }); }
        // Cuenta autenticada (email ya confirmado) sin fila en profesionales: viene de un registro (signUp) que
        // no pudo crearla al momento porque Supabase exigía confirmar el correo primero. Decisión de Juan
        // (2026-11-27): lo resolvemos aquí, no con un trigger en Supabase, para no tocar nada fuera de este código.
        return window.IASC_ALMACEN.listo.then(function () {
          var pendiente = window.IASC_ALMACEN.getItem("iasc-pendiente-nombre");
          if (pendiente) {
            return crearFilaProfesional(ses.user.id, pendiente).then(function (r2) {
              if (r2.error) return pintarLogin("No se pudo crear tu perfil de profesional: " + r2.error.message);
              try { window.IASC_ALMACEN.removeItem("iasc-pendiente-nombre"); } catch (x) {}
              S.nombre = r2.data.nombre; S.tokenReservas = r2.data.token_reservas;
              return cargar().then(function () { pintar(); vigilar(); });
            });
          }
          return pintarCompletarPerfil(ses.user);
        });
      });
    });
  }

  function pintarCompletarPerfil(usuario) {
    raiz.innerHTML = '<form class="login" id="f-completar"><h1>Casi está</h1><p class="sub">Tu cuenta (' + esc(usuario.email) + ') está confirmada. Solo falta tu nombre para crear tu perfil de profesional.</p>' +
      '<label><span>Tu nombre</span><input id="cp-nombre" maxlength="60" required></label>' +
      '<button class="pri" type="submit" style="width:100%">Crear mi perfil</button></form>';
    document.getElementById("f-completar").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var nombre = document.getElementById("cp-nombre").value.trim(); if (!nombre) return;
      crearFilaProfesional(usuario.id, nombre).then(function (r) {
        if (r.error) { pintarCompletarPerfil(usuario); return toast("No se pudo crear: " + r.error.message); }
        S.usuario = usuario; S.nombre = r.data.nombre; S.tokenReservas = r.data.token_reservas;
        cargar().then(function () { pintar(); vigilar(); });
      });
    });
  }

  var modoRegistro = false;
  function pintarLogin(mensaje, esOk) {
    if (modoRegistro) return pintarRegistro(mensaje);
    raiz.innerHTML = '<form class="login" id="f-login" autocomplete="on"><h1>IASC</h1><p class="sub">Herramienta del profesional</p>' +
      '<label><span>Usuario</span><input id="l-usuario" name="username" autocomplete="username" required></label>' +
      '<label><span>Contraseña</span><input id="l-clave" name="password" type="password" autocomplete="current-password" required></label>' +
      (mensaje ? '<p class="' + (esOk ? "ok" : "ko") + '">' + esc(mensaje) + "</p>" : "") +
      '<button class="pri" type="submit" style="width:100%">Entrar</button>' +
      '<p class="enlace-registro"><a href="#" id="l-ir-registro">¿Eres un profesional nuevo? Regístrate</a></p>' +
      '<p class="beta small" style="margin-top:14px">Beta: usuario <b>admin</b>. Si aún tienes la contraseña inicial, IASC te pedirá cambiarla al entrar.</p></form>';
    document.getElementById("f-login").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var u = document.getElementById("l-usuario").value, c = document.getElementById("l-clave").value;
      entrar(u, c).then(function (r) {
        if (r.error) return pintarLogin("Usuario o contraseña incorrectos.");
        S.claveBeta = c === "admin";   // la contraseña de la beta en una web pública: hay que cambiarla ya
        window.IASC_ALMACEN.listo.then(function () { try { if (S.claveBeta) window.IASC_ALMACEN.setItem("iasc-clave-beta", "1"); else window.IASC_ALMACEN.removeItem("iasc-clave-beta"); } catch (x) {} });
        arrancar();
      });
    });
    document.getElementById("l-ir-registro").addEventListener("click", function (ev) { ev.preventDefault(); modoRegistro = true; pintarRegistro(); });
  }

  function pintarRegistro(mensaje, esError) {
    raiz.innerHTML = '<form class="login" id="f-registro" autocomplete="on"><h1>IASC</h1><p class="sub">Crear cuenta de profesional</p>' +
      '<label><span>Tu nombre</span><input id="r-nombre" maxlength="60" required></label>' +
      '<label><span>Email</span><input id="r-email" name="email" type="email" autocomplete="email" required></label>' +
      '<label><span>Contraseña (mínimo 10 caracteres)</span><input id="r-clave" name="new-password" type="password" autocomplete="new-password" minlength="10" required></label>' +
      (mensaje ? '<p class="' + (esError ? "ko" : "ok") + '">' + esc(mensaje) + "</p>" : "") +
      '<button class="pri" type="submit" style="width:100%">Registrarme</button>' +
      '<p class="enlace-registro"><a href="#" id="l-ir-login">Ya tengo cuenta, entrar</a></p></form>';
    document.getElementById("l-ir-login").addEventListener("click", function (ev) { ev.preventDefault(); modoRegistro = false; pintarLogin(); });
    document.getElementById("f-registro").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var nombre = document.getElementById("r-nombre").value.trim();
      var email = document.getElementById("r-email").value.trim();
      var clave = document.getElementById("r-clave").value;
      if (!nombre) return;
      sb.auth.signUp({ email: email, password: clave }).then(function (r) {
        if (r.error) return pintarRegistro(r.error.message, true);
        if (r.data.session) {
          // Confirmación de email desactivada: ya hay sesión, creamos la fila de profesional ahora mismo.
          return crearFilaProfesional(r.data.user.id, nombre).then(function (r2) {
            if (r2.error) return pintarRegistro("Cuenta creada, pero no se pudo crear tu perfil: " + r2.error.message, true);
            arrancar();
          });
        }
        // Confirmación de email activada: no hay sesión todavía. Guardamos el nombre para crear la fila
        // en cuanto vuelva autenticado (tras confirmar el correo), en arrancar().
        window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.setItem("iasc-pendiente-nombre", nombre); } catch (x) {} });
        modoRegistro = false;
        pintarLogin("Cuenta creada. Revisa tu correo (" + email + ") para confirmarla y luego inicia sesión aquí.", true);
      });
    });
  }

  // ---------- datos ----------
  function cargar() {
    return Promise.all([
      sb.from("pacientes").select("*").order("creado", { ascending: false }),
      sb.from("convocatorias").select("*").order("creado", { ascending: false }),
      sb.from("envios").select("id,participante,paciente,convocatoria,bytes,sha256,recibido,leido,app,sesion").order("recibido", { ascending: false }),
      sb.from("citas").select("*").order("inicio", { ascending: true })
    ]).then(function (r) {
      r.forEach(function (x) { if (x.error) throw x.error; });
      S.pacientes = r[0].data; S.convocatorias = r[1].data; S.envios = r[2].data; S.citas = r[3].data;
      S.ultimoEnvio = S.envios.reduce(function (m, e) { return Math.max(m, e.id); }, S.ultimoEnvio);
    }).catch(function (e) { S.msg = "Error al cargar: " + (e.message || e); });
  }

  // Aviso cuando alguien termina un test: se consulta cada 20 s (y notificación del sistema si se permite).
  function vigilar() {
    pedirPermisoAvisos();
    atenderLecturas();
    setInterval(atenderLecturas, 20000);
    setInterval(function () {
      sb.from("envios").select("id,participante,recibido").gt("id", S.ultimoEnvio).then(function (r) {
        if (r.error || !r.data.length) return;
        if (S.notifTest) r.data.forEach(function (e) {
          var t = "Test terminado: " + (e.participante || "sin nombre") + " · " + fecha(e.recibido);
          toast(t);
          avisoSistema(t);
        });
        cargar().then(pintar);
      });
    }, 20000);
  }

  // ---------- pintado ----------
  function iniciales(nombre) { var p = (nombre || "").trim().split(/\s+/); return ((p[0] || "?")[0] + (p[1] ? p[1][0] : "")).toUpperCase(); }
  function pintar() {
    var nuevos = S.envios.filter(function (e) { return !e.leido; }).length;
    var tabs = [["buzon", "Buzón" + (nuevos ? '<span class="insignia">' + nuevos + "</span>" : "")], ["pacientes", "Pacientes"], ["agenda", "Agenda"], ["tests", "Tests y enlaces"], ["estadisticas", "Estadísticas"], ["info", "Info"], ["licencias", "Licencias"]];
    var h = '<header class="barra"><button class="hamburguesa" data-a="menu-abrir" aria-label="Abrir menú">☰</button><span class="marca">IASC</span>' +
      (nuevos ? '<span class="insignia insignia-cabecera" title="Fichas sin leer">' + nuevos + "</span>" : "") +
      '<button class="usuario" data-a="vista" data-v="ajustes" aria-label="Tu cuenta y ajustes" title="' + esc(S.nombre) + '">' + esc(iniciales(S.nombre)) + "</button></header>" +
      '<div class="fondo-panel' + (S.menuAbierto ? " abierto" : "") + '" data-a="menu-cerrar"></div>' +
      '<aside class="panel-lateral' + (S.menuAbierto ? " abierto" : "") + '"><button class="cerrar-panel" data-a="menu-cerrar" aria-label="Cerrar menú">✕</button>' +
      '<div class="panel-cab"><span class="avatar">' + esc(iniciales(S.nombre)) + '</span><span class="panel-marca">IASC</span></div>' +
      '<nav class="tabs">' + tabs.map(function (t) { return '<button data-a="vista" data-v="' + t[0] + '" class="' + (S.vista === t[0] || (S.vista === "ficha" && t[0] === "buzon") || (S.vista === "paciente" && t[0] === "pacientes") ? "on" : "") + '">' + t[1] + "</button>"; }).join("") + "</nav>" +
      '<div class="panel-cuenta"><span class="quien">' + esc(S.nombre) + '</span><button data-a="vista" data-v="ajustes">Ajustes</button><button data-a="vista" data-v="cuenta">Cambiar contraseña</button><button data-a="salir">Salir</button></div>' +
      '</aside><main class="cuerpo v-' + S.vista + '">';
    if (S.msg) h += '<p class="aviso">' + esc(S.msg) + "</p>";
    if (S.claveBeta && S.vista !== "cuenta") h += '<p class="aviso"><b>Estás usando la contraseña de la beta en una web pública.</b> Cualquiera que la conozca vería tu buzón. <button class="mini pri" data-a="vista" data-v="cuenta">Cambiarla ahora</button></p>';
    if (S.vista === "cuenta") { raiz.innerHTML = h + vCuenta() + "</main>"; return; }
    h += ({ buzon: vBuzon, pacientes: vPacientes, paciente: vPaciente, tests: vTests, agenda: vAgenda, estadisticas: vEstadisticas, ficha: vFicha, info: vInfo, licencias: vLicencias, ajustes: vAjustes }[S.vista] || vBuzon)();
    raiz.innerHTML = h + "</main>";
    if (S.vista === "ficha") montarFicha();
  }

  function filaEnvio(e) {
    var c = S.convocatorias.filter(function (x) { return x.id === e.convocatoria; })[0];
    var p = e.paciente ? paciente(e.paciente) : null;
    return '<tr class="clic' + (e.leido ? "" : " nuevo") + '" data-a="abrir" data-id="' + e.id + '"><td>' + fecha(e.recibido) + "</td><td>" + (p ? puntoColor(p) : "") + esc(e.participante || "—") + "</td><td>" +
      (c ? c.tests.map(function (t) { return '<span class="chip">' + esc(nombreTest(t)) + "</span>"; }).join("") : '<span class="chip">' + (e.convocatoria ? "enlace" : "test Android") + "</span>") +
      "</td><td>" + (e.leido ? '<span class="mut small">leída</span>' : '<span class="chip abierta">nueva</span>') + "</td></tr>";
  }

  function vBuzon() {
    var q = S.filtro.trim().toLowerCase();
    var lista = S.envios.filter(function (e) { return !q || (e.participante || "").toLowerCase().indexOf(q) >= 0; });
    return '<h2>Buzón de entrada</h2><p class="mut">Cada test terminado llega aquí solo, con fecha y hora del servidor, y queda hasta que se borre. Se comprueba la huella SHA-256 al abrirlo. El punto junto al nombre marca a quien ya es recurrente (más de una ficha) y el color que le hayas puesto.</p>' +
      '<div class="fila" style="margin-bottom:12px"><input class="crece" id="f-filtro" placeholder="Buscar por nombre" value="' + esc(S.filtro) + '"><button data-a="recargar">Actualizar</button></div>' +
      (lista.length ? '<div class="tabla-scroll"><table class="lista"><thead><tr><th>Recibido</th><th>Paciente</th><th>Test</th><th>Estado</th></tr></thead><tbody>' + lista.map(filaEnvio).join("") + "</tbody></table></div>"
        : '<div class="tarjeta"><p>Aún no ha llegado ningún test. Crea un paciente y un enlace en <b>Tests y enlaces</b>.</p></div>');
  }

  function vPacientes() {
    var ps = S.pacientes.slice();
    var ultimo = function (p) { var e = S.envios.filter(function (x) { return x.paciente === p.id; })[0]; return e ? new Date(e.recibido).getTime() : new Date(p.creado).getTime(); };
    var q = S.filtroPac.trim().toLowerCase();
    if (q) ps = ps.filter(function (p) { return p.nombre.toLowerCase().indexOf(q) >= 0; });
    if (S.orden === "nombre") ps.sort(function (a, b) { return a.nombre.localeCompare(b.nombre, "es"); }); else ps.sort(function (a, b) { return ultimo(b) - ultimo(a); });
    return '<h2>Pacientes</h2><div class="tarjeta"><form id="f-paciente" class="fila"><label class="crece" style="margin:0"><span>Nuevo paciente (nombre real)</span><input id="p-nombre" maxlength="40" placeholder="Nombre y apellido" required></label><button class="pri" type="submit" style="align-self:flex-end">Añadir</button></form></div>' +
      '<div class="fila" style="margin-bottom:10px"><input id="f-filtro-pac" placeholder="Buscar paciente" value="' + esc(S.filtroPac) + '" style="max-width:260px"><span class="mut small">Ordenar:</span><button class="mini" data-a="orden" data-v="reciente"' + (S.orden === "reciente" ? ' disabled' : "") + '>Más reciente</button><button class="mini" data-a="orden" data-v="nombre"' + (S.orden === "nombre" ? " disabled" : "") + ">Nombre</button></div>" +
      (ps.length ? '<div class="tabla-scroll"><table class="lista"><thead><tr><th>Paciente</th><th>Estado</th><th>Motivo</th><th>Fichas</th><th>Enlaces abiertos</th><th>Último movimiento</th></tr></thead><tbody>' + ps.map(function (p) {
        var n = nFichas(p.id), ab = S.convocatorias.filter(function (c) { return c.paciente === p.id && estadoConv(c) === "abierta"; }).length;
        return '<tr class="clic" data-a="paciente" data-id="' + p.id + '"><td>' + puntoColor(p) + "<b>" + esc(p.nombre) + "</b></td><td><span class=\"chip\">" + esc(ESTADOS_PAC[p.estado] || p.estado) + "</span></td><td>" + esc((p.motivo_consulta || "").slice(0, 40)) + "</td><td>" + n + "</td><td>" + ab + "</td><td>" + fecha(ultimo(p)) + "</td></tr>";
      }).join("") + "</tbody></table></div>" : '<p class="mut">Sin pacientes todavía.</p>') +
      '<p class="mut small">Transferir fichas a otro profesional: pendiente (hoy solo hay un profesional en la beta).</p>';
  }

  // ---------- compartir: WhatsApp, correo y portapapeles (se abre la app del profesional; IASC no envía nada) ----------
  function filaCompartir(url, texto, asunto) {
    var msj = texto + " " + url;
    return '<button class="mini" data-a="copiar" data-url="' + esc(url) + '">Copiar enlace</button>' +
      '<button class="mini" data-a="copiar" data-url="' + esc(msj) + '">Copiar mensaje</button>' +
      '<a class="mini" href="https://wa.me/?text=' + encodeURIComponent(msj) + '" target="_blank" rel="noopener">WhatsApp</a>' +
      '<a class="mini" href="mailto:?subject=' + encodeURIComponent(asunto) + "&body=" + encodeURIComponent(msj) + '">Correo</a>' +
      '<button class="mini" data-a="qr-copiar" data-url="' + esc(url) + '">Copiar QR</button>' +
      '<button class="mini" data-a="qr-enviar" data-url="' + esc(url) + '">Enviar o guardar QR</button>' +
      (PUEDE_COMPARTIR ? '<button class="mini" data-a="compartir" data-url="' + esc(url) + '">Compartir…</button>' : "");
  }
  function copiarTexto(t, aviso) {
    var respaldo = function () {
      var a = document.createElement("textarea"); a.value = t; document.body.appendChild(a); a.select();
      var ok = false; try { ok = document.execCommand("copy"); } catch (x) {}
      a.remove(); toast(ok ? aviso : "No se pudo copiar: selecciónalo y cópialo a mano.");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(function () { toast(aviso); }, respaldo); else respaldo();
  }
  function qrPng(texto) {
    var q = qrcode(0, "M"); q.addData(texto); q.make();
    var n = q.getModuleCount(), p = 10, m = 4, c = document.createElement("canvas"); c.width = c.height = (n + 2 * m) * p;
    var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.fillStyle = "#000";
    for (var f = 0; f < n; f++) for (var k = 0; k < n; k++) if (q.isDark(f, k)) g.fillRect((k + m) * p, (f + m) * p, p, p);
    return new Promise(function (ok) { c.toBlob(ok, "image/png"); });
  }

  function bloqueEnlace(c) {
    var url = urlTest(c.token), est = estadoConv(c);
    return '<div class="tarjeta"><div class="enlace"><div><p style="margin-top:0"><span class="chip ' + est + '">' + est + "</span> " + esc(TIPOS[c.tipo] ? TIPOS[c.tipo].nombre : c.tipo) + " · " +
      c.tests.map(function (t) { return '<span class="chip">' + esc(nombreTest(t)) + "</span>"; }).join("") + '</p><input readonly value="' + esc(url) + '" data-sel="1">' +
      '<p class="mut small">Creado ' + fecha(c.creado) + " · caduca " + fecha(c.caduca) + (c.usada ? " · enviado " + fecha(c.usada) : "") + "</p>" +
      '<div class="fila">' + (est === "abierta" ? filaCompartir(url, "Hola. Este es tu enlace para el test (caduca y solo sirve una vez):", "Tu enlace para el test") : "") +
      '<a class="mini" href="' + esc(url) + '" target="_blank" rel="noopener">Abrir el test</a>' +
      (est === "abierta" ? '<button class="mini" data-a="revocar" data-id="' + c.id + '">Anular</button>' : "") +
      (est === "caducada" ? '<button class="mini" data-a="renovar" data-id="' + c.id + '">Renovar 72 h</button>' : "") + "</div></div>" +
      '<div class="qr">' + (est === "abierta" ? qrSvg(url) : "") + "</div></div></div>";
  }

  function vPaciente() {
    var p = paciente(S.sel); if (!p) { S.vista = "pacientes"; return vPacientes(); }
    var envs = S.envios.filter(function (e) { return e.paciente === p.id; }), convs = S.convocatorias.filter(function (c) { return c.paciente === p.id; });
    var citasP = S.citas.filter(function (c) { return c.paciente === p.id; });
    var edad = p.nacimiento ? Math.floor((Date.now() - new Date(p.nacimiento).getTime()) / 31557600000) : null;
    return '<p><button class="mini" data-a="vista" data-v="pacientes">← Pacientes</button></p><h2>' + puntoColor(p) + esc(p.nombre) + '</h2><p class="mut small">Alta ' + fecha(p.creado) + (esRecurrente(p.id) ? " · recurrente" : " · nuevo") + (edad !== null ? " · " + edad + " años" : "") + "</p>" +
      '<div class="fila"><button class="pri" data-a="nuevo-enlace" data-id="' + p.id + '">Nueva convocatoria</button><button data-a="nueva-cita" data-id="' + p.id + '">Nueva cita</button></div>' +
      '<div class="tarjeta"><h3 style="margin-top:0">Datos del paciente</h3><form id="f-paciente-editar" class="fila" data-id="' + p.id + '">' +
      '<label style="min-width:160px"><span>Estado</span><select id="pe-estado">' + Object.keys(ESTADOS_PAC).map(function (k) { return '<option value="' + k + '"' + (p.estado === k ? " selected" : "") + ">" + ESTADOS_PAC[k] + "</option>"; }).join("") + "</select></label>" +
      '<label class="crece"><span>Motivo de consulta</span><input id="pe-motivo" value="' + esc(p.motivo_consulta || "") + '" maxlength="200"></label>' +
      '<label style="min-width:150px"><span>Género</span><select id="pe-genero"><option value="">—</option>' + Object.keys(GENEROS).map(function (k) { return '<option value="' + k + '"' + (p.genero === k ? " selected" : "") + ">" + GENEROS[k] + "</option>"; }).join("") + "</select></label>" +
      '<label style="min-width:150px"><span>Fecha de nacimiento</span><input id="pe-nacimiento" type="date" value="' + esc(p.nacimiento || "") + '"></label>' +
      '<label style="min-width:160px"><span>Ciudad</span><input id="pe-ciudad" value="' + esc(p.ciudad || "") + '" maxlength="60"></label>' +
      '<label style="min-width:220px"><span>Color (marca visual, opcional)</span><div class="fila">' + ["", "lavanda", "naranja", "lima", "rosa"].map(function (c) { return '<button type="button" class="mini color-op' + (p.color === c || (!p.color && !c) ? " on" : "") + '" data-a="color-op" data-color="' + c + '" style="' + (c ? "background:" + COLORES[c] + ";border-color:" + COLORES[c] : "") + '">' + (c || "ninguno") + "</button>"; }).join("") + "</div></label>" +
      '<button class="pri" type="submit" style="align-self:flex-end">Guardar</button></form></div>' +
      "<h3>Citas (" + citasP.length + ")</h3>" + (citasP.length ? citasP.map(filaCita).join("") : '<p class="mut">Sin citas.</p>') +
      "<h3>Fichas (" + envs.length + ")</h3>" + (envs.length ? '<div class="tabla-scroll"><table class="lista"><thead><tr><th>Recibido</th><th>Paciente</th><th>Test</th><th>Estado</th></tr></thead><tbody>' + envs.map(filaEnvio).join("") + "</tbody></table></div>" : '<p class="mut">Sin fichas aún.</p>') +
      "<h3>Convocatorias y enlaces</h3>" + (convs.length ? convs.map(bloqueEnlace).join("") : '<p class="mut">Sin enlaces.</p>');
  }

  // Selector de paciente con la opción de escribir uno nuevo ahí mismo
  function selectorPaciente(pref) {
    var elegido = S.sel && paciente(S.sel) ? S.sel : (S.pacientes[0] ? S.pacientes[0].id : "__nuevo");
    return '<label class="crece"><span>Paciente</span><select id="' + pref + '-paciente" data-nuevo="' + pref + '-nuevo">' +
      S.pacientes.map(function (p) { return '<option value="' + p.id + '"' + (elegido === p.id ? " selected" : "") + ">" + esc(p.nombre) + "</option>"; }).join("") +
      '<option value="__nuevo"' + (elegido === "__nuevo" ? " selected" : "") + ">+ Paciente nuevo…</option></select></label>" +
      '<label class="crece" id="' + pref + '-nuevo"' + (elegido === "__nuevo" ? "" : " hidden") + '><span>Nombre del paciente nuevo</span><input id="' + pref + '-nombre" maxlength="40" placeholder="Nombre y apellido"></label>';
  }
  // Devuelve el id del paciente elegido; si es nuevo, lo crea antes. null = falta el nombre o no se pudo crear.
  function pacienteDelFormulario(pref) {
    var v = document.getElementById(pref + "-paciente").value;
    if (v !== "__nuevo") return Promise.resolve(v);
    var nom = document.getElementById(pref + "-nombre").value.trim();
    if (!nom) { toast("Escribe el nombre del paciente nuevo."); return Promise.resolve(null); }
    var ya = S.pacientes.filter(function (p) { return p.nombre.toLowerCase() === nom.toLowerCase(); })[0];
    if (ya) return Promise.resolve(ya.id);
    return sb.from("pacientes").insert({ nombre: nom }).select().single().then(function (r) {
      if (r.error) { toast("No se creó el paciente: " + r.error.message); return null; }
      S.pacientes.unshift(r.data); return r.data.id;
    });
  }

  function vTests() {
    var h = '<h2>Tests y enlaces</h2><div class="tarjeta"><h3 style="margin-top:0">Nueva convocatoria</h3>';
    h += '<form id="f-conv"><div class="fila">' + selectorPaciente("c") + "</div>" +
      '<fieldset style="border:0;padding:0;margin:10px 0"><legend class="mut small" style="font-weight:600">Qué se envía</legend>' +
      Object.keys(TIPOS).map(function (k, i) { return '<label style="margin:6px 0"><input type="radio" name="c-tipo" value="' + k + '"' + (i === 0 ? " checked" : "") + ' style="width:auto;min-height:0"> <b>' + TIPOS[k].nombre + '</b> <span class="mut small">· ' + esc(TIPOS[k].texto) + "</span></label>"; }).join("") +
      '</fieldset><div id="c-sueltos" class="aviso" hidden>' + DISPONIBLES.map(function (t) { return '<label style="margin:4px 0"><input type="checkbox" value="' + t.id + '" style="width:auto;min-height:0"> ' + esc(t.nombre) + ' <span class="mut small">(' + t.items + " ítems)</span></label>"; }).join("") + "</div>" +
      '<label><span>Caduca en (horas, mínimo 24)</span><input id="c-horas" type="number" min="24" max="720" value="72"></label>' +
      '<button class="pri" type="submit">Generar enlace</button></form></div>';
    if (S.nuevoEnlace) h += "<h3>Enlace generado</h3>" + bloqueEnlace(S.nuevoEnlace);
    var abiertas = S.convocatorias.filter(function (c) { return estadoConv(c) === "abierta" && (!S.nuevoEnlace || c.id !== S.nuevoEnlace.id); });
    h += "<h3>Enlaces abiertos (" + abiertas.length + ")</h3>" + (abiertas.length ? abiertas.map(function (c) { var p = paciente(c.paciente); return '<p class="small" style="margin:12px 0 4px"><b>' + esc(p ? p.nombre : "?") + "</b></p>" + bloqueEnlace(c); }).join("") : '<p class="mut">Ninguno.</p>');
    return h;
  }

  // ---------- agenda (citas; interacción sin IA: cada cita enlaza con su paciente) ----------
  var COL_CITA = { pendiente: "", confirmada: "abierta", cancelada: "revocada", completada: "usada" };
  function fechaHora(t) { var d = new Date(t); return d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", timeZone: "Europe/Madrid" }) + " " + d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }); }
  function filaCita(c) {
    var p = c.paciente ? paciente(c.paciente) : null;
    return '<div class="tarjeta cita"><div class="fila"><span class="chip ' + (COL_CITA[c.estado] || "") + '">' + esc(c.estado) + "</span>" +
      (p ? '<button class="mini" data-a="paciente" data-id="' + p.id + '">' + puntoColor(p) + esc(p.nombre) + "</button>" : c.reservable ? '<span class="chip abierta">Libre para reserva pública</span>' : '<span class="mut">Sin paciente</span>') +
      '<span class="mut">' + fechaHora(c.inicio) + " – " + fechaHora(c.fin) + "</span></div>" +
      (c.notas ? '<p class="mut small" style="margin:6px 0 0">' + esc(c.notas) + "</p>" : "") +
      '<div class="fila" style="margin-top:6px">' +
      (c.estado !== "confirmada" ? '<button class="mini" data-a="cita-estado" data-id="' + c.id + '" data-v="confirmada">Confirmar</button>' : "") +
      (c.estado !== "completada" ? '<button class="mini" data-a="cita-estado" data-id="' + c.id + '" data-v="completada">Completada</button>' : "") +
      (c.estado !== "cancelada" ? '<button class="mini" data-a="cita-estado" data-id="' + c.id + '" data-v="cancelada">Cancelar</button>' : "") +
      '<button class="mini" data-a="cita-borrar" data-id="' + c.id + '">Eliminar</button></div></div>';
  }
  function isoLocal(d) { var p = function (n) { return ("0" + n).slice(-2); }; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()); }
  function isoFecha(d) { var p = function (n) { return ("0" + n).slice(-2); }; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
  function mismoDia(a, b) { return isoFecha(a) === isoFecha(b); }

  // ---------- agenda: vista semana (rejilla tipo eholo/Jane App) ----------
  var HORA_INICIO = 8, HORA_FIN = 21, PX_HORA = 48;   // 8:00–21:00, 48 px por hora
  var DIAS_NOM = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  function lunesDeSemana(offset) {
    var d = new Date(); d.setHours(0, 0, 0, 0);
    var dow = (d.getDay() + 6) % 7;   // lunes = 0
    d.setDate(d.getDate() - dow + offset * 7);
    return d;
  }
  function minutosAPx(dt) { return Math.max(0, (dt.getHours() - HORA_INICIO) * 60 + dt.getMinutes()) * (PX_HORA / 60); }
  function formatoRangoSemana(lunes) {
    var dom = new Date(lunes); dom.setDate(lunes.getDate() + 6);
    var opts = { day: "2-digit", month: "2-digit" };
    return lunes.toLocaleDateString("es-ES", opts) + " – " + dom.toLocaleDateString("es-ES", opts);
  }
  function vAgendaSemana() {
    var lunes = lunesDeSemana(S.semanaOffset), hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    var dias = []; for (var i = 0; i < 7; i++) { var d = new Date(lunes); d.setDate(lunes.getDate() + i); dias.push(d); }
    var alturaTotal = (HORA_FIN - HORA_INICIO) * PX_HORA;
    var horas = []; for (var hh = HORA_INICIO; hh < HORA_FIN; hh++) horas.push(hh);
    var cabecera = '<div class="semana-cab"><div></div>' + dias.map(function (d) {
      return '<div class="dia-nom' + (mismoDia(d, hoy) ? " hoy" : "") + '">' + DIAS_NOM[(d.getDay() + 6) % 7] + " " + d.getDate() + "</div>";
    }).join("") + "</div>";
    var horasCol = '<div class="horas-col">' + horas.map(function (hh) { return '<div class="hora-e">' + hh + ":00</div>"; }).join("") + "</div>";
    var cols = dias.map(function (d) {
      var fecha = isoFecha(d);
      var citasDia = S.citas.filter(function (c) { return mismoDia(new Date(c.inicio), d); });
      var bloques = citasDia.map(function (c) {
        var ini = new Date(c.inicio), fin = new Date(c.fin);
        var top = minutosAPx(ini), altura = Math.max(18, minutosAPx(fin) - top);
        var p = c.paciente ? paciente(c.paciente) : null;
        var etq = p ? p.nombre : (c.reservable ? "Libre (reserva pública)" : "Sin paciente");
        return '<div class="cita-bloque ' + c.estado + (c.reservable ? " reservable" : "") + '"' + (p ? ' data-a="paciente" data-id="' + p.id + '"' : "") +
          ' style="top:' + top + 'px;height:' + altura + 'px" title="' + esc(etq + " · " + fechaHora(c.inicio) + "–" + fechaHora(c.fin) + (c.notas ? " · " + c.notas : "")) + '">' +
          '<b>' + ini.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }) + "</b> " + esc(etq) + "</div>";
      }).join("");
      return '<div class="dia-col" data-fecha="' + fecha + '" style="height:' + alturaTotal + 'px">' + bloques + "</div>";
    }).join("");
    return '<div class="fila" style="margin-bottom:8px">' +
      '<button class="mini" data-a="semana" data-v="-1">‹ Semana anterior</button>' +
      '<button class="mini" data-a="semana" data-v="0">Hoy</button>' +
      '<button class="mini" data-a="semana" data-v="1">Semana siguiente ›</button>' +
      '<span class="mut small">' + formatoRangoSemana(lunes) + '</span></div>' +
      '<p class="mut small">Haz clic en un hueco libre de la rejilla para crear una cita a esa hora.</p>' +
      '<div class="semana"><div class="semana-scroll">' + cabecera + '<div class="semana-cuerpo">' + horasCol + '<div class="dias-rejilla">' + cols + "</div></div></div></div>";
  }
  function manejarClicSemana(col, ev) {
    var rect = col.getBoundingClientRect();
    var escala = rect.height ? col.offsetHeight / rect.height : 1;   // la interfaz va al 80 % (zoom)
    var minutos = Math.round(((ev.clientY - rect.top) * escala / PX_HORA * 60) / 30) * 30;
    minutos = Math.max(0, Math.min((HORA_FIN - HORA_INICIO) * 60 - 30, minutos));
    var ini = new Date(col.getAttribute("data-fecha") + "T00:00:00"); ini.setMinutes(HORA_INICIO * 60 + minutos);
    S.prefillCita = { inicio: isoLocal(ini), fin: isoLocal(new Date(ini.getTime() + 3600000)) };
    S.agendaVista = "semana"; pintar();
    var form = document.getElementById("f-cita"); if (form) { form.scrollIntoView({ behavior: "smooth", block: "center" }); var sel = document.getElementById("ci-paciente"); if (sel) sel.focus(); }
  }

  function vEnlaceReservas() {
    if (!S.tokenReservas) return '<div class="tarjeta"><h3 style="margin-top:0">Enlace de reservas</h3>' +
      '<p class="mut small">Un enlace tuyo (no de un paciente concreto) donde cualquiera ve los huecos que marques como "libres para reserva pública" arriba y reserva uno sin cuenta. Se crea el paciente con el nombre que escriba.</p>' +
      '<button class="pri" data-a="generar-reservas">Generar enlace de reservas</button></div>';
    var url = urlReserva(S.tokenReservas);
    return '<div class="tarjeta"><h3 style="margin-top:0">Enlace de reservas</h3><div class="enlace"><div>' +
      '<p class="mut small">Cualquiera con este enlace ve tus huecos libres para reserva pública (arriba) y reserva uno sin cuenta.</p>' +
      '<input readonly value="' + esc(url) + '" data-sel="1">' +
      '<div class="fila" style="margin-top:8px">' + filaCompartir(url, "Hola. Aquí puedes reservar tu cita:", "Reserva de cita") +
      '<a class="mini" href="' + esc(url) + '" target="_blank" rel="noopener">Abrirlo</a>' +
      '<button class="mini" data-a="generar-reservas">Regenerar (invalida el anterior)</button></div></div>' +
      '<div class="qr">' + qrSvg(url) + "</div></div></div>";
  }
  function vAgenda() {
    var ahora = Date.now();
    var ahora2 = new Date(Date.now() + 36e5); ahora2.setMinutes(0, 0, 0);
    var fin2 = new Date(ahora2.getTime() + 36e5);
    var iniVal = S.prefillCita ? S.prefillCita.inicio : isoLocal(ahora2);
    var finVal = S.prefillCita ? S.prefillCita.fin : isoLocal(fin2);
    var h = '<h2>Agenda</h2><p class="mut">Citas con tus pacientes. No hay videollamada ni cobro integrados: solo la cita, enlazada con su ficha.</p>' +
      '<div class="tarjeta"><h3 style="margin-top:0">Nueva cita</h3>' +
      '<form id="f-cita" class="fila">' +
      selectorPaciente("ci") +
      '<label><span>Empieza</span><input id="ci-inicio" type="datetime-local" value="' + iniVal + '" required></label>' +
      '<label><span>Termina</span><input id="ci-fin" type="datetime-local" value="' + finVal + '" required></label>' +
      '<label class="crece"><span>Notas (opcional)</span><input id="ci-notas" maxlength="200"></label>' +
      '<label style="min-width:260px"><span>&nbsp;</span><input type="checkbox" id="ci-reservable" style="width:auto;min-height:0;vertical-align:middle"> <span class="small">Hueco libre para reserva pública (sin paciente)</span></label>' +
      '<button class="pri" type="submit" style="align-self:flex-end">Crear cita</button></form></div>' +
      vEnlaceReservas() +
      '<div class="fila" style="margin-bottom:10px"><a class="mini" href="#" data-a="ics">Descargar calendario (.ics)</a><span class="mut small">Para añadirlo a Google Calendar, Outlook o el calendario del móvil.</span>' +
      '<span class="crece"></span><button class="mini' + (S.agendaVista === "semana" ? " on" : "") + '" data-a="agenda-vista" data-v="semana">Semana</button><button class="mini' + (S.agendaVista === "lista" ? " on" : "") + '" data-a="agenda-vista" data-v="lista">Lista</button></div>';
    if (S.agendaVista === "lista") {
      var prox = S.citas.filter(function (c) { return c.estado !== "cancelada" && new Date(c.fin).getTime() >= ahora; }).sort(function (a, b) { return new Date(a.inicio) - new Date(b.inicio); });
      var pasadas = S.citas.filter(function (c) { return c.estado === "cancelada" || new Date(c.fin).getTime() < ahora; }).sort(function (a, b) { return new Date(b.inicio) - new Date(a.inicio); });
      h += "<h3>Próximas (" + prox.length + ")</h3>" + (prox.length ? prox.map(filaCita).join("") : '<p class="mut">Sin citas próximas.</p>') +
        "<h3>Pasadas o canceladas (" + pasadas.length + ")</h3>" + (pasadas.length ? pasadas.slice(0, 20).map(filaCita).join("") : '<p class="mut">Ninguna.</p>');
    } else {
      h += vAgendaSemana();
    }
    return h;
  }
  function icsEscapar(s) { return String(s || "").replace(/[\\;,]/g, function (c) { return "\\" + c; }).replace(/\n/g, "\\n"); }
  function icsFecha(t) { return new Date(t).toISOString().replace(/[-:]/g, "").split(".")[0] + "Z"; }
  function descargarIcs() {
    var l = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//IASC//Agenda//ES", "CALSCALE:GREGORIAN"];
    S.citas.forEach(function (c) {
      if (c.estado === "cancelada") return;
      var p = c.paciente ? paciente(c.paciente) : null;
      l.push("BEGIN:VEVENT", "UID:" + c.id + "@iasc", "DTSTAMP:" + icsFecha(Date.now()), "DTSTART:" + icsFecha(c.inicio), "DTEND:" + icsFecha(c.fin),
        "SUMMARY:" + icsEscapar(p ? p.nombre : "Cita"), "DESCRIPTION:" + icsEscapar(c.notas || ""),
        "STATUS:" + (c.estado === "completada" ? "CONFIRMED" : c.estado === "confirmada" ? "CONFIRMED" : "TENTATIVE"), "END:VEVENT");
    });
    l.push("END:VCALENDAR");
    descargar("iasc-agenda.ics", l.join("\r\n"), "text/calendar");
  }

  // ---------- estadísticas (datos propios, sin coste, sin librería de gráficos) ----------
  function barraStat(etq, n, total, color) {
    var pct = total ? Math.round(n / total * 100) : 0;
    return '<div class="stat-f"><span class="stat-e">' + esc(etq) + '</span><div class="stat-b"><div class="stat-r" style="width:' + Math.max(pct, n ? 3 : 0) + "%" + (color ? ";background:" + color : "") + '"></div></div><span class="stat-n">' + n + " · " + pct + "%</span></div>";
  }
  function barraApilada(etq, nuevos, recurrentes, maxTotal) {
    var total = nuevos + recurrentes;
    var pctN = maxTotal ? Math.max(nuevos ? 3 : 0, nuevos / maxTotal * 100) : 0;
    var pctR = maxTotal ? Math.max(recurrentes ? 3 : 0, recurrentes / maxTotal * 100) : 0;
    return '<div class="stat-f"><span class="stat-e">' + esc(etq) + '</span><div class="stat-b stat-apilada">' +
      (nuevos ? '<div class="stat-r" style="width:' + pctN + '%;background:var(--naranja);border-radius:999px 0 0 999px"></div>' : "") +
      (recurrentes ? '<div class="stat-r" style="width:' + pctR + '%;background:var(--lav);border-radius:' + (nuevos ? "0" : "999px 0 0") + ' 999px 0"></div>' : "") +
      '</div><span class="stat-n">' + total + "</span></div>";
  }
  function vEstadisticas() {
    var ps = S.pacientes, total = ps.length;
    var porEstado = {}; Object.keys(ESTADOS_PAC).forEach(function (k) { porEstado[k] = 0; });
    var porGenero = {}; Object.keys(GENEROS).forEach(function (k) { porGenero[k] = 0; }); porGenero["sin_dato"] = 0;
    var porCiudad = {}, recurrentes = 0, nuevos = 0;
    ps.forEach(function (p) {
      porEstado[p.estado] = (porEstado[p.estado] || 0) + 1;
      porGenero[p.genero || "sin_dato"] = (porGenero[p.genero || "sin_dato"] || 0) + 1;
      var ciu = (p.ciudad || "").trim(); if (ciu) porCiudad[ciu] = (porCiudad[ciu] || 0) + 1;
      if (esRecurrente(p.id)) recurrentes++; else nuevos++;
    });
    var motivos = {};
    ps.forEach(function (p) { var m = (p.motivo_consulta || "").trim(); if (m) motivos[m] = (motivos[m] || 0) + 1; });
    var topMotivos = Object.keys(motivos).sort(function (a, b) { return motivos[b] - motivos[a]; }).slice(0, 8);
    var topCiudades = Object.keys(porCiudad).sort(function (a, b) { return porCiudad[b] - porCiudad[a]; }).slice(0, 8);

    // Rango de fechas: filtra envíos y citas (los datos del paciente en sí no llevan fecha propia que valga la pena filtrar)
    var desde = S.statDesde ? new Date(S.statDesde + "T00:00:00") : null;
    var hasta = S.statHasta ? new Date(S.statHasta + "T23:59:59") : null;
    function enRango(t) { var d = new Date(t); return (!desde || d >= desde) && (!hasta || d <= hasta); }
    var enviosF = S.envios.filter(function (e) { return enRango(e.recibido); });
    var citasF = S.citas.filter(function (c) { return enRango(c.inicio); });

    var citasPorEstado = { pendiente: 0, confirmada: 0, cancelada: 0, completada: 0 };
    citasF.forEach(function (c) { citasPorEstado[c.estado] = (citasPorEstado[c.estado] || 0) + 1; });

    // Nuevos vs recurrentes por mes: el primer envío de cada paciente (en TODO su historial, no solo el rango) cuenta como "nuevo"
    var primerEnvio = {};
    S.envios.slice().sort(function (a, b) { return new Date(a.recibido) - new Date(b.recibido); }).forEach(function (e) {
      if (e.paciente && !primerEnvio[e.paciente]) primerEnvio[e.paciente] = e.id;
    });
    var porMes = {};
    enviosF.forEach(function (e) {
      var d = new Date(e.recibido), clave = d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2);
      if (!porMes[clave]) porMes[clave] = { nuevos: 0, recurrentes: 0 };
      if (e.paciente && primerEnvio[e.paciente] === e.id) porMes[clave].nuevos++; else porMes[clave].recurrentes++;
    });
    var mesesOrden = Object.keys(porMes).sort();
    var maxMes = mesesOrden.reduce(function (m, k) { return Math.max(m, porMes[k].nuevos + porMes[k].recurrentes); }, 0);
    function nombreMes(clave) { var p = clave.split("-"); return new Date(Number(p[0]), Number(p[1]) - 1, 1).toLocaleDateString("es-ES", { month: "long", year: "numeric" }); }

    return '<h2>Estadísticas</h2><p class="mut">Solo con tus propios datos: nada se calcula con IA ni sale de tu cuenta.</p>' +
      '<div class="tarjeta"><h3 style="margin-top:0">Rango de fechas</h3><p class="mut small">Filtra los envíos y las citas de abajo. Los datos del paciente (estado, género, ciudad…) se cuentan siempre sobre todos tus pacientes.</p>' +
      '<div class="fila"><label style="margin:0"><span>Desde</span><input id="st-desde" type="date" value="' + esc(S.statDesde) + '"></label>' +
      '<label style="margin:0"><span>Hasta</span><input id="st-hasta" type="date" value="' + esc(S.statHasta) + '"></label>' +
      (S.statDesde || S.statHasta ? '<button class="mini" data-a="stat-rango" style="align-self:flex-end">Quitar filtro</button>' : "") + "</div></div>" +
      '<div class="tarjeta"><h3 style="margin-top:0">Pacientes por estado (' + total + ")</h3>" + Object.keys(ESTADOS_PAC).map(function (k) { return barraStat(ESTADOS_PAC[k], porEstado[k], total); }).join("") + "</div>" +
      '<div class="tarjeta"><h3 style="margin-top:0">Nuevos y recurrentes</h3>' + barraStat("Nuevos (1 ficha o menos)", nuevos, total, "var(--naranja)") + barraStat("Recurrentes (más de 1 ficha)", recurrentes, total, "var(--lav)") + "</div>" +
      (mesesOrden.length ? '<div class="tarjeta"><h3 style="margin-top:0">Nuevos vs. recurrentes por mes (' + enviosF.length + " fichas en el rango)</h3>" +
        '<p class="mut small"><span class="leyenda"><span class="punto-leyenda" style="background:var(--naranja)"></span>Nuevos</span> <span class="leyenda"><span class="punto-leyenda" style="background:var(--lav)"></span>Recurrentes</span></p>' +
        mesesOrden.map(function (k) { return barraApilada(nombreMes(k), porMes[k].nuevos, porMes[k].recurrentes, maxMes); }).join("") + "</div>" : "") +
      (topMotivos.length ? '<div class="tarjeta"><h3 style="margin-top:0">Motivo de consulta más frecuente</h3>' + topMotivos.map(function (m) { return barraStat(m, motivos[m], total); }).join("") + "</div>" : "") +
      (Object.values(porGenero).some(Boolean) && total ? '<div class="tarjeta"><h3 style="margin-top:0">Pacientes por género</h3>' + Object.keys(GENEROS).map(function (k) { return barraStat(GENEROS[k], porGenero[k], total); }).join("") + (porGenero.sin_dato ? barraStat("Sin dato", porGenero.sin_dato, total) : "") + "</div>" : "") +
      (topCiudades.length ? '<div class="tarjeta"><h3 style="margin-top:0">Pacientes por ciudad</h3>' + topCiudades.map(function (c) { return barraStat(c, porCiudad[c], total); }).join("") + "</div>" : "") +
      '<div class="tarjeta"><h3 style="margin-top:0">Citas por estado (' + citasF.length + ")</h3>" + Object.keys(citasPorEstado).map(function (k) { return barraStat(k, citasPorEstado[k], citasF.length); }).join("") + "</div>";
  }

  // ---------- ficha ----------
  var F = { envio: null, reg: null, verificado: null, versiones: [] };
  function vFicha() {
    var e = F.envio; if (!e) return '<p class="mut">Cargando ficha…</p>';
    var ult = F.versiones.length ? F.versiones[F.versiones.length - 1] : null;
    return '<p><button class="mini" data-a="vista" data-v="buzon">← Buzón</button>' + (e.paciente ? ' <button class="mini" data-a="paciente" data-id="' + e.paciente + '">Ver paciente</button>' : "") + "</p>" +
      '<div class="ficha-cab"><h2>' + esc(e.participante || "sin nombre") + "</h2><div>Recibido " + fecha(e.recibido) + " · " + e.bytes + " bytes · versión " + (F.versiones.length + 1) + " (v1 = la recibida, inmutable)</div>" +
      '<div class="small">Huella SHA-256 <code>' + esc(e.sha256.slice(0, 16)) + "…</code> " + (F.verificado === null ? "comprobando…" : F.verificado ? '<span class="chip ver">verificada</span>' : '<span class="chip nover">NO coincide</span>') + "</div>" +
      bloqueLectura() +
      (ult && ult.notas ? '<div class="notas-fijadas"><b>Notas del profesional (v' + ult.version + ", " + fecha(ult.creado) + "):</b>\n" + esc(ult.notas) + "</div>" : "") + "</div>" +
      '<div class="fila" style="margin-bottom:10px"><button data-a="exp-word">Word (.doc)</button><button data-a="exp-html">HTML</button><button data-a="exp-pdf">PDF (imprimir)</button><button data-a="copiar-ficha">Copiar resumen</button><button data-a="exp-json">Registro JSON</button><button data-a="imp-lectura">Importar lectura</button><input type="file" id="lec-archivo" accept=".json,application/json" hidden>' +
      (PUEDE_COMPARTIR ? '<button data-a="exp-compartir">Compartir…</button>' : "") + "</div>" +
      '<iframe class="hoja" id="hoja" title="Ficha" sandbox="allow-scripts allow-modals allow-popups allow-downloads"></iframe>' +
      '<div class="tarjeta" style="margin-top:14px"><h3 style="margin-top:0">Notas del profesional</h3><p class="mut small">Escribe lo que quieras. Cada guardado crea una versión nueva (v2, v3…); la v1 recibida no cambia nunca y las notas van a la cabecera al exportar.</p>' +
      '<textarea id="n-notas" spellcheck="false">' + esc(ult ? ult.notas : "") + '</textarea><div class="fila" style="margin-top:8px"><button class="pri" data-a="guardar-notas">Guardar como v' + (F.versiones.length + 2) + "</button></div>" +
      (F.versiones.length ? '<ul class="versiones small">' + F.versiones.map(function (v) { return "<li>v" + v.version + " · " + fecha(v.creado) + " · " + esc((v.notas || "").slice(0, 80)) + "</li>"; }).join("") + "<li>v1 · " + fecha(e.recibido) + " · recibida</li></ul>" : "") + "</div>";
  }
  function docFicha(modo) {
    var est = F.reg && F.reg.estado; if (!est) return "<p>Registro ilegible.</p>";
    var inf = Analisis.analizar(DATOS, est);
    var html = Hoja.documento(DATOS, inf, est, modo);
    var ult = F.versiones.length ? F.versiones[F.versiones.length - 1] : null;
    if (modo === "export" && ult && ult.notas) html = html.replace(/<body[^>]*>/, function (b) { return b + '<div style="font-family:system-ui,sans-serif;background:#fff;border-left:5px solid #6D55C9;padding:8px 12px;margin:0 0 10px;white-space:pre-wrap"><b>Notas del profesional (v' + ult.version + "):</b>\n" + esc(ult.notas) + "</div>"; });
    return { html: html, inf: inf, est: est };
  }
  // ---------- lectura de evaluación (la hace la IA fuera de IASC, con el registro seudonimizado) ----------
  // Va en una versión de la ficha; manda la última. La que ya venga dentro del registro (los personajes) se respeta.
  function ponerLectura() {
    var con = F.versiones.filter(function (v) { return v.lectura; });
    if (con.length && F.reg && F.reg.estado) F.reg.estado.lectura = con[con.length - 1].lectura;
  }
  function importarLectura(texto) {
    var l; try { l = JSON.parse(texto); } catch (x) { return toast("Ese archivo no es un JSON."); }
    var est = F.reg && F.reg.estado;
    if (!l || !l.items || !Array.isArray(l.hipotesis)) return toast("Ese archivo no es una lectura de evaluación.");
    if (!est || l.sesion !== est.id) return toast("Esa lectura es de otro registro: no se guarda.");
    var v = F.versiones.length + 2, ult = F.versiones.length ? F.versiones[F.versiones.length - 1] : null;
    sb.from("fichas_versiones").insert({ envio: F.envio.id, version: v, notas: ult ? ult.notas : "", lectura: l }).select().single().then(function (r) {
      if (r.error) return toast("No se guardó: " + r.error.message);
      F.versiones.push(r.data); ponerLectura(); toast("Lectura guardada (v" + v + ")"); pintar();
    });
  }

  // Lectura automática: la pide IASC a la Edge Function «lectura» (la clave de la API solo está en el servidor).
  var AUTO_DESDE = "2026-11-28"; // los envíos anteriores no se piden solos, para no gastar sin querer
  var intentadas = {};
  function pedida(envio) { return (S.pedidas || []).filter(function (p) { return p.envio === envio; })[0]; }
  function llamarLectura(cuerpo) {
    return sb.functions.invoke("lectura", { body: cuerpo }).then(function (r) {
      if (!r.error) return r.data;
      var ctx = r.error.context;
      return (ctx && ctx.json ? ctx.json() : Promise.reject()).then(function (j) { return { error: j.error || j.message }; }, function () { return { error: r.error.message }; });
    });
  }
  function recargarPedidas() {
    return sb.from("lecturas_pedidas").select("*").then(function (r) { S.pedidas = r.error ? null : r.data; }); // null: falta la tabla
  }
  function refrescarAbierta(envio) {
    if (S.vista !== "ficha" || !F.envio || F.envio.id !== envio) return;
    var notas = document.getElementById("n-notas"), borrador = notas ? notas.value : null;
    sb.from("fichas_versiones").select("*").eq("envio", envio).order("version").then(function (r) {
      if (r.error) return;
      F.versiones = r.data; ponerLectura(); pintar();
      var n = document.getElementById("n-notas"); if (n && borrador !== null) n.value = borrador; // no pisar lo que se está escribiendo
    });
  }
  function pedirLectura(envio, extra) {
    var cuerpo = { accion: "pedir", envio: envio };
    if (extra) { cuerpo.ocultar = extra.ocultar; cuerpo.revisado = true; }
    return llamarLectura(cuerpo).then(function (d) {
      if (d.error && extra !== undefined) toast("No se pidió la lectura: " + d.error);
      return recargarPedidas().then(function () { refrescarAbierta(envio); return d; });
    });
  }
  // Cada 20 s: pide las lecturas de los test nuevos y recoge las que ya estén.
  function atenderLecturas() {
    recargarPedidas().then(function () {
      if (!S.pedidas) return;
      S.pedidas.filter(function (p) { return p.estado === "pendiente"; }).forEach(function (p) {
        llamarLectura({ accion: "recoger", envio: p.envio }).then(function (d) {
          if (d.estado === "hecha") { toast("Lectura de evaluación lista"); avisoSistema("Lectura de evaluación lista"); }
          if (d.estado && d.estado !== "pendiente") recargarPedidas().then(function () { refrescarAbierta(p.envio); });
        });
      });
      if (!S.lecturaAuto) return;
      var nuevos = S.envios.filter(function (e) { return e.convocatoria && e.recibido >= AUTO_DESDE && !pedida(e.id) && !intentadas[e.id]; });
      if (nuevos.length) { intentadas[nuevos[0].id] = true; pedirLectura(nuevos[0].id); } // de una en una
    });
  }
  function bloqueLectura() {
    var tiene = F.reg && F.reg.estado && F.reg.estado.lectura;
    if (tiene) return '<div class="small">Con lectura de evaluación</div>';
    var p = pedida(F.envio.id);
    if (p && p.estado === "pendiente") return '<div class="small">Lectura de evaluación en camino: suele tardar unos minutos y, como mucho, 24 h.</div>';
    if (p && p.estado === "revisar") return '<div class="small">Antes de pedir la lectura, quita de esta lista lo que <b>no</b> sea un nombre de persona o de lugar. Lo que quede se oculta a la IA.</div>' +
      '<div class="fila"><input id="lec-nombres" value="' + esc(p.detalle || "") + '" style="flex:1;min-width:200px"><button class="mini" data-a="lec-revisado">Ocultar y pedir lectura</button></div>';
    return '<div class="small">' + (p && p.estado === "error" ? "No salió la lectura: " + esc(p.detalle || "") : "Sin lectura de evaluación todavía") +
      ' <button class="mini" data-a="lec-pedir">Pedir lectura</button></div>';
  }

  var HOJA_OSCURA = [
    "body{background:#232325}",
    ".hoja,.hoja table,.hoja .t,.hoja.pop,.hoja .btt,.hoja .despues,.hoja .lec,dialog#hoja-dlg{color:#f5edd6}",
    ".hoja,dialog#hoja-dlg{background:#2c2c2f;color-scheme:dark}",
    ".hoja .mu,.hoja .brs,.hoja .cod,.hoja .cmt,.hoja .antes,.hoja .pie,.hoja .ref,.hoja .t th{color:#bbb39c}",
    ".hoja .blk,.hoja .blk.sub,.hoja .t td,.hoja .t th,.hoja .card,.hoja .ref,.hoja .foco{border-color:#46464c}",
    ".hoja .blk.sub,.hoja .blk.farmacos,.hoja .blk.hallazgos,.hoja .blk.pasos,.hoja .blk.cambios,.hoja .farm,.hoja .sint,.hoja .caja,.hoja .card,.hoja .enf-c,.hoja .pt,.hoja details.ex{background:#2c2c2f;border-color:#46464c}",
    ".hoja .blk>summary:hover{background:#36363a}",
    ".hoja .interp,.hoja .sig,.hoja .expl,.hoja .ord-p,.hoja .t tr.gh td,.hoja .caja.relato,.hoja .card>.ct,.hoja mark,.hoja .nota,.hoja .retrato,.hoja .bi,.hoja .bar,.hoja .chip.ol,.hoja .x{background:#36363a;color:#f5edd6;border-color:#55555c}",
    ".hoja .caja.fort{background:#2f3a26;border-color:#46562f}.hoja .lec.v,.hoja .anad{background:#27412c;color:#e4f3dd}.hoja .lec.r,.hoja .borr{background:#4a2b30;color:#ffdede}",
    ".hoja .ct2,.hoja .sec-t,.hoja details.ex>summary,.hoja .farm-d,.hoja .glos dt,.hoja .ref b,.hoja .auto,.hoja .t tr.gh td,.hoja.pop h3,.hoja .card>.ct{color:#c4b6ff}",
    // El recuadro de «De un vistazo» se queda blanco: su letra va oscura (el marfil no se leía)
    ".hoja .caja.retrato,.hoja .caja.retrato b,.hoja .caja.retrato .ind-an,.hoja .caja.retrato .ind-an b{color:#26223a}.hoja .caja.retrato .mu{color:#5d5870}"
  ].join("");
  function montarFicha() {
    var fr = document.getElementById("hoja"); if (!fr || !F.reg) return;
    var d = docFicha("vista"); if (typeof d === "string") { fr.srcdoc = d; return; }
    var ctx = JSON.stringify({ datos: DATOS, inf: d.inf, est: d.est }).replace(/<\//g, "<\\/");
    var html = document.documentElement.classList.contains("tema-claro") ? d.html : d.html.replace("</head>", "<style>" + HOJA_OSCURA + "</style></head>");
    fr.srcdoc = html.replace("</body></html>", '<script type="application/json" id="hoja-ctx">' + ctx + '</script><script src="hoja.js"></script><script>Hoja.init(function(){return JSON.parse(document.getElementById("hoja-ctx").textContent)});</script></body></html>');
  }
  function abrirFicha(id) {
    S.vista = "ficha"; F = { envio: null, reg: null, verificado: null, versiones: [] }; pintar();
    Promise.all([sb.from("envios").select("*").eq("id", id).single(), sb.from("fichas_versiones").select("*").eq("envio", id).order("version")]).then(function (r) {
      if (r[0].error) { S.msg = "No se pudo abrir: " + r[0].error.message; S.vista = "buzon"; return pintar(); }
      F.envio = r[0].data; F.reg = registroDe(F.envio); F.versiones = r[1].data || []; ponerLectura();
      pintar();
      sha256Hex(F.envio.registro).then(function (h) { F.verificado = h === F.envio.sha256; pintar(); });
      if (!F.envio.leido) sb.from("envios").update({ leido: new Date().toISOString() }).eq("id", id).then(function () { var e = S.envios.filter(function (x) { return x.id === id; })[0]; if (e) e.leido = new Date().toISOString(); });
    });
  }

  function esCuentaBeta() { return !S.usuario || /@iasc\.local$/.test(S.usuario.email || ""); }
  function vCuenta() {
    if (!esCuentaBeta()) {
      return '<h2>Cambiar contraseña</h2><div class="tarjeta" style="max-width:420px"><p class="mut">Te enviamos un enlace a <b>' + esc(S.usuario.email) + '</b> para elegir una contraseña nueva.</p>' +
        '<button class="pri" data-a="enviar-reset">Enviar enlace por email</button></div>';
    }
    return '<h2>Cambiar contraseña</h2><form class="tarjeta" id="f-clave" style="max-width:420px"><label><span>Contraseña nueva (mínimo 10 caracteres)</span><input id="k-1" type="password" autocomplete="new-password" minlength="10" required></label>' +
      '<label><span>Repítela</span><input id="k-2" type="password" autocomplete="new-password" minlength="10" required></label><button class="pri" type="submit">Guardar</button>' +
      '<p class="mut small">Se aplica al momento. El usuario sigue siendo <b>admin</b>.</p></form>';
  }
  function vAjustes() {
    function seg(grupo, actual, opciones) {
      return '<div class="segmentado">' + opciones.map(function (o) { return '<button data-a="' + grupo + '" data-v="' + o[0] + '" class="' + (actual === o[0] ? "on" : "") + '">' + o[1] + "</button>"; }).join("") + "</div>";
    }
    return '<h2>Ajustes</h2>' +
      '<div class="tarjeta"><h3 style="margin-top:0">Tu cuenta</h3><p><b>' + esc(S.nombre) + "</b>" + (S.usuario && S.usuario.email ? '<br><span class="mut small">' + esc(S.usuario.email) + "</span>" : "") + "</p>" +
      '<div class="fila"><button class="mini" data-a="vista" data-v="cuenta">Cambiar contraseña</button><button class="mini" data-a="salir">Salir</button></div></div>' +
      '<div class="tarjeta"><h3 style="margin-top:0">Tema</h3>' +
      '<div class="ajustes-fila"><span>Apariencia</span>' + seg("tema", S.tema, [["oscuro", "Oscuro"], ["claro", "Claro"], ["sistema", "Según el sistema"]]) + "</div>" +
      '<div class="ajustes-fila"><span>Tamaño de visualización</span>' + seg("tamano", S.tamano, [["pequeno", "Pequeño"], ["mediano", "Mediano"], ["grande", "Grande"]]) + "</div></div>" +
      '<div class="tarjeta"><h3 style="margin-top:0">Lectura de evaluación</h3>' +
      '<div class="ajustes-fila"><span>Pedirla sola al llegar un test (usa la API de pago)</span><input type="checkbox" id="aj-lectura-auto" style="width:auto;min-height:0"' + (S.lecturaAuto ? " checked" : "") + "></div></div>" +
      '<div class="tarjeta"><h3 style="margin-top:0">Notificaciones</h3>' +
      '<div class="ajustes-fila"><span>Avisarme cuando alguien completa o actualiza un test</span><input type="checkbox" id="aj-notif-test" style="width:auto;min-height:0"' + (S.notifTest ? " checked" : "") + "></div>" +
      '<p class="mut small">De momento solo se avisa de tests (buzón). Pendiente: un aviso parecido para citas de la Agenda (recordatorio antes de la hora, o cuando alguien reserva por el enlace público) — primer diseño, aún sin construir.</p></div>';
  }
  function vInfo() {
    return '<h2>Info</h2><div class="tarjeta"><p><b>IASC</b> es la herramienta del profesional. Desde aquí se crean los enlaces a los test, llegan las respuestas y se leen las fichas.</p>' +
      "<ol><li>Creas un paciente con su nombre.</li><li>Generas una convocatoria: valoración inicial, batería completa o test sueltos. Sale un enlace y su QR, propios de ese paciente y de ese envío, válidos 72 h y de un solo uso.</li>" +
      "<li>La persona hace el test en la web, sin instalar nada ni crear cuenta. El borrador se guarda cifrado en su dispositivo hasta que autoriza el envío.</li>" +
      "<li>Al enviar, el servidor (Supabase, UE) guarda el registro, calcula su huella SHA-256 y cierra el enlace. La persona ve «Enviado y comprobado»; tú recibes el aviso aquí.</li>" +
      "<li>La ficha se pinta con el mismo motor del test. Tus notas crean versiones nuevas; la recibida no cambia.</li></ol>" +
      '<p class="mut small">La puntuación la calcula el código, no la IA. Esto no es un diagnóstico: son datos para que el profesional valore. Riesgo: PHQ-9 ítem 9 > 0 para el test y muestra 024 y 112.</p></div>';
  }
  function vLicencias() {
    return '<h2>Licencias</h2><div class="tarjeta"><h3 style="margin-top:0">Test</h3><ul>' +
      "<li><b>Mini-IPIP</b>: dominio público (ipip.ori.org).</li><li><b>PHQ-9 y GAD-7</b>: Pfizer, sin autorización necesaria.</li>" +
      "<li><b>CORE-10</b>: CORE System Trust, libre sin modificar.</li><li><b>ASRS, 7 Up 7 Down, HCL-32</b>: piden permiso para uso comercial; en el piloto, libres.</li>" +
      "<li><b>PCL-5</b>: dominio público.</li><li>De pago y fuera: MMPI, 16PF, MCMI, BDI-II, STAI, SCL-90.</li></ul>" +
      '<h3>Software</h3><ul><li>Supabase JS (MIT), Capacitor (MIT), qrcode-generator (MIT).</li></ul><p class="mut small">Detalle en docs/registro-derechos-licencias-test.md.</p></div>';
  }

  // ---------- acciones ----------
  raiz.addEventListener("click", function (ev) {
    var b = ev.target.closest("[data-a]");
    if (!b) {
      var s = ev.target.closest("[data-sel]"); if (s) { s.select(); return; }
      if (ev.target.closest(".cita-bloque")) return;
      var col = ev.target.closest(".dia-col"); if (col) manejarClicSemana(col, ev);
      return;
    }
    var a = b.getAttribute("data-a"), id = b.getAttribute("data-id");
    if (a === "vista") { S.vista = b.getAttribute("data-v"); S.msg = ""; S.menuAbierto = false; if (S.vista !== "tests") S.nuevoEnlace = null; pintar(); }
    else if (a === "menu-abrir") { S.menuAbierto = true; pintar(); }
    else if (a === "menu-cerrar") { S.menuAbierto = false; pintar(); }
    else if (a === "tamano") {
      S.tamano = b.getAttribute("data-v"); aplicarTamano(); pintar();
      window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.setItem("iasc-tamano", S.tamano); } catch (x) {} });
    }
    else if (a === "tema") {
      S.tema = b.getAttribute("data-v"); aplicarTema(); pintar();
      window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.setItem("iasc-tema", S.tema); } catch (x) {} });
    }
    else if (a === "enviar-reset") {
      sb.auth.resetPasswordForEmail(S.usuario.email).then(function (r) {
        toast(r.error ? "No se pudo enviar: " + r.error.message : "Enlace enviado a " + S.usuario.email);
      });
    }
    else if (a === "salir") { sb.auth.signOut().then(function () { location.reload(); }); }
    else if (a === "recargar") { cargar().then(pintar); }
    else if (a === "abrir") { abrirFicha(Number(id)); }
    else if (a === "paciente") { S.sel = id; S.vista = "paciente"; pintar(); }
    else if (a === "orden") { S.orden = b.getAttribute("data-v"); pintar(); }
    else if (a === "nuevo-enlace") { S.sel = id; S.vista = "tests"; S.nuevoEnlace = null; pintar(); }
    else if (a === "nueva-cita") { S.sel = id; S.vista = "agenda"; S.prefillCita = null; pintar(); }
    else if (a === "agenda-vista") { S.agendaVista = b.getAttribute("data-v"); pintar(); }
    else if (a === "stat-rango") { S.statDesde = ""; S.statHasta = ""; pintar(); }
    else if (a === "generar-reservas") {
      var tok = token();
      sb.from("profesionales").update({ token_reservas: tok }).eq("usuario", S.usuario.id).then(function (r) {
        if (r.error) return toast("No se pudo generar: " + r.error.message);
        S.tokenReservas = tok; toast("Enlace de reservas generado"); pintar();
      });
    }
    else if (a === "semana") { var v = b.getAttribute("data-v"); S.semanaOffset = v === "0" ? 0 : S.semanaOffset + Number(v); pintar(); }
    else if (a === "color-op") { var grp = b.closest(".fila"); if (grp) grp.querySelectorAll(".color-op").forEach(function (x) { x.classList.toggle("on", x === b); }); }
    else if (a === "cita-estado") { sb.from("citas").update({ estado: b.getAttribute("data-v") }).eq("id", id).then(function (r) { if (r.error) return toast(r.error.message); cargar().then(pintar); }); }
    else if (a === "cita-borrar") { sb.from("citas").delete().eq("id", id).then(function (r) { if (r.error) return toast(r.error.message); S.citas = S.citas.filter(function (c) { return c.id !== id; }); pintar(); }); }
    else if (a === "ics") { ev.preventDefault(); descargarIcs(); }
    else if (a === "copiar") { copiarTexto(b.getAttribute("data-url"), "Copiado al portapapeles"); }
    else if (a === "copiar-ficha") { var df = docFicha("vista"); if (typeof df !== "string") copiarTexto(Hoja.resumenTexto(DATOS, df.inf), "Resumen copiado"); }
    else if (a === "qr-copiar") {
      if (NATIVO) return qrPng(b.getAttribute("data-url")).then(function (png) { compartirArchivoNativo("enlace-qr.png", png, "image/png", "Código QR"); });
      if (!window.ClipboardItem || !navigator.clipboard || !navigator.clipboard.write) return toast("Aquí no se puede copiar la imagen: usa «Enviar o guardar QR».");
      navigator.clipboard.write([new ClipboardItem({ "image/png": qrPng(b.getAttribute("data-url")) })]).then(function () { toast("QR copiado"); }, function () { toast("No se pudo copiar la imagen."); });
    }
    else if (a === "qr-enviar") {
      qrPng(b.getAttribute("data-url")).then(function (png) {
        if (NATIVO) return compartirArchivoNativo("enlace-qr.png", png, "image/png", "Código QR");
        var f = new File([png], "enlace-qr.png", { type: "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [f] })) return navigator.share({ files: [f], title: "Código QR" }).catch(function () {});
        descargar("enlace-qr.png", png, "image/png"); toast("QR descargado: adjúntalo al correo o al chat.");
      });
    }
    else if (a === "compartir" && NATIVO) { PL.Share.share({ title: "Test", text: "Tu enlace para el test (válido unos días): " + b.getAttribute("data-url"), dialogTitle: "Enviar el enlace" }).catch(function () {}); }
    else if (a === "compartir") { navigator.share({ title: "Test", text: "Tu enlace para el test (válido unos días):", url: b.getAttribute("data-url") }).catch(function () {}); }
    else if (a === "revocar") { sb.from("convocatorias").update({ revocada: true }).eq("id", id).then(function (r) { if (r.error) toast(r.error.message); cargar().then(pintar); }); }
    else if (a === "renovar") { sb.from("convocatorias").update({ caduca: new Date(Date.now() + 72 * 3600e3).toISOString() }).eq("id", id).then(function (r) { if (r.error) toast(r.error.message); cargar().then(pintar); }); }
    else if (a === "guardar-notas") {
      var notas = document.getElementById("n-notas").value, v = F.versiones.length + 2;
      sb.from("fichas_versiones").insert({ envio: F.envio.id, version: v, notas: notas }).select().single().then(function (r) {
        if (r.error) return toast("No se guardó: " + r.error.message);
        F.versiones.push(r.data); toast("Guardada v" + v); pintar();
      });
    }
    else if (a === "exp-word") { descargar(nombreArchivo(F.envio, "doc"), docFicha("export").html, "application/msword"); }
    else if (a === "exp-html") { descargar(nombreArchivo(F.envio, "html"), docFicha("export").html, "text/html"); }
    else if (a === "lec-pedir") { b.disabled = true; pedirLectura(F.envio.id, null); }
    else if (a === "lec-revisado") {
      b.disabled = true;
      pedirLectura(F.envio.id, { ocultar: document.getElementById("lec-nombres").value.split(",").map(function (x) { return x.trim(); }).filter(Boolean) });
    }
    else if (a === "imp-lectura") { document.getElementById("lec-archivo").click(); }
    else if (a === "exp-json") { descargar(nombreArchivo(F.envio, "json"), F.envio.registro, "application/json"); }
    else if (a === "exp-pdf" && NATIVO) {
      if (!PL.IascNativo) return toast("Falta el plugin de impresión.");
      PL.IascNativo.imprimir({ html: docFicha("export").html, nombre: nombreArchivo(F.envio, "pdf").replace(/\.pdf$/, "") }).catch(function (e) { toast("No se pudo imprimir: " + (e.message || e)); });
    }
    else if (a === "exp-pdf") { var w = window.open("", "_blank"); if (w) { w.document.write(docFicha("export").html); w.document.close(); w.focus(); w.print(); } }
    else if (a === "exp-compartir" && NATIVO) { compartirArchivoNativo(nombreArchivo(F.envio, "html"), docFicha("export").html, "text/html", "Ficha " + F.envio.participante); }
    else if (a === "exp-compartir") {
      var f = new File([docFicha("export").html], nombreArchivo(F.envio, "html"), { type: "text/html" });
      if (navigator.canShare && navigator.canShare({ files: [f] })) navigator.share({ files: [f], title: "Ficha " + F.envio.participante }).catch(function () {});
      else toast("Este navegador no comparte archivos: usa Word o PDF.");
    }
  });
  raiz.addEventListener("input", function (ev) {
    if (ev.target.id === "f-filtro") { S.filtro = ev.target.value; var pos = ev.target.selectionStart; pintar(); var f = document.getElementById("f-filtro"); f.focus(); f.setSelectionRange(pos, pos); }
    if (ev.target.id === "f-filtro-pac") { S.filtroPac = ev.target.value; var pos2 = ev.target.selectionStart; pintar(); var fp = document.getElementById("f-filtro-pac"); fp.focus(); fp.setSelectionRange(pos2, pos2); }
  });
  raiz.addEventListener("change", function (ev) {
    if (ev.target.name === "c-tipo") document.getElementById("c-sueltos").hidden = ev.target.value !== "sueltos";
    var nuevo = ev.target.getAttribute && ev.target.getAttribute("data-nuevo");
    if (nuevo) { var caja = document.getElementById(nuevo); caja.hidden = ev.target.value !== "__nuevo"; if (!caja.hidden) caja.querySelector("input").focus(); }
    if (ev.target.id === "lec-archivo" && ev.target.files[0]) ev.target.files[0].text().then(importarLectura);
    if (ev.target.id === "st-desde") { S.statDesde = ev.target.value; pintar(); }
    if (ev.target.id === "st-hasta") { S.statHasta = ev.target.value; pintar(); }
    if (ev.target.id === "aj-lectura-auto") {
      S.lecturaAuto = ev.target.checked;
      window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.setItem("iasc-lectura-auto", S.lecturaAuto ? "1" : "0"); } catch (x) {} });
    }
    if (ev.target.id === "aj-notif-test") {
      S.notifTest = ev.target.checked;
      window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.setItem("iasc-notif-test", S.notifTest ? "1" : "0"); } catch (x) {} });
    }
  });
  raiz.addEventListener("submit", function (ev) {
    if (ev.target.id === "f-clave") {
      ev.preventDefault();
      var k1 = document.getElementById("k-1").value, k2 = document.getElementById("k-2").value;
      if (k1 !== k2) return toast("No coinciden.");
      if (k1.length < 10 || k1 === "admin") return toast("Usa al menos 10 caracteres.");
      sb.auth.updateUser({ password: "iasc:" + k1 }).then(function (r) {
        if (r.error) return toast("No se cambió: " + r.error.message);
        S.claveBeta = false; window.IASC_ALMACEN.listo.then(function () { try { window.IASC_ALMACEN.removeItem("iasc-clave-beta"); } catch (x) {} }); S.vista = "buzon"; toast("Contraseña cambiada."); pintar();
      });
      return;
    }
    if (ev.target.id === "f-paciente") {
      ev.preventDefault();
      var nom = document.getElementById("p-nombre").value.trim(); if (!nom) return;
      sb.from("pacientes").insert({ nombre: nom }).select().single().then(function (r) {
        if (r.error) return toast(/duplicate|unique/.test(r.error.message) ? "Ya tienes un paciente con ese nombre." : r.error.message);
        S.pacientes.unshift(r.data); toast("Paciente añadido"); pintar();
      });
    }
    if (ev.target.id === "f-paciente-editar") {
      ev.preventDefault();
      var pid = ev.target.getAttribute("data-id");
      var colorBtn = ev.target.querySelector(".color-op.on");
      var cambios = {
        estado: document.getElementById("pe-estado").value,
        motivo_consulta: document.getElementById("pe-motivo").value.trim(),
        genero: document.getElementById("pe-genero").value || null,
        nacimiento: document.getElementById("pe-nacimiento").value || null,
        ciudad: document.getElementById("pe-ciudad").value.trim(),
        color: (colorBtn && colorBtn.getAttribute("data-color")) || null
      };
      sb.from("pacientes").update(cambios).eq("id", pid).select().single().then(function (r) {
        if (r.error) return toast("No se guardó: " + r.error.message);
        var i = S.pacientes.findIndex(function (p) { return p.id === pid; }); if (i >= 0) S.pacientes[i] = r.data;
        toast("Guardado"); pintar();
      });
    }
    if (ev.target.id === "f-cita") {
      ev.preventDefault();
      var reservable = document.getElementById("ci-reservable").checked;
      var ini = document.getElementById("ci-inicio").value, finv = document.getElementById("ci-fin").value;
      if (!ini || !finv) return toast("Falta la hora de inicio o de fin.");
      if (new Date(finv) <= new Date(ini)) return toast("La hora de fin debe ser posterior a la de inicio.");
      var notasCita = document.getElementById("ci-notas").value.trim();
      (reservable ? Promise.resolve(null) : pacienteDelFormulario("ci")).then(function (pac) {
        if (!reservable && !pac) return;   // pacienteDelFormulario ya avisó por qué
        sb.from("citas").insert({ paciente: pac, inicio: new Date(ini).toISOString(), fin: new Date(finv).toISOString(), notas: notasCita, reservable: reservable }).select().single()
          .then(function (r) { if (r.error) return toast("No se creó: " + r.error.message); S.citas.push(r.data); S.prefillCita = null; toast(reservable ? "Hueco libre creado" : "Cita creada"); pintar(); });
      });
    }
    if (ev.target.id === "f-conv") {
      ev.preventDefault();
      var tipo = (document.querySelector('input[name="c-tipo"]:checked') || {}).value || "inicial";
      var tests = tipo === "sueltos" ? Array.prototype.map.call(document.querySelectorAll("#c-sueltos input:checked"), function (x) { return x.value; }) : TIPOS[tipo].tests;
      if (!tests.length) return toast("Elige al menos un test.");
      var horas = Math.max(24, Math.min(720, Number(document.getElementById("c-horas").value) || 72));
      pacienteDelFormulario("c").then(function (pac) {
        if (!pac) return;
        var fila = { paciente: pac, tipo: tipo, tests: tests, token: token(), caduca: new Date(Date.now() + horas * 3600e3).toISOString() };
        sb.from("convocatorias").insert(fila).select().single().then(function (r) {
          if (r.error) return toast("No se creó: " + r.error.message);
          S.convocatorias.unshift(r.data); S.nuevoEnlace = r.data; S.sel = r.data.paciente; pintar();
        });
      });
    }
  });

  arrancar();
})();
