// Página pública de reserva: …/reserva/?t=<token_reservas del profesional>
//
// DISEÑO (revisar antes de dar por bueno; sigue el patrón de enlace-iasc.js):
//   · El enlace es del PROFESIONAL, no de un paciente: un token aleatorio de 128 bits guardado en
//     profesionales.token_reservas (se genera una vez desde IASC, botón "Generar enlace de reservas"
//     en Agenda, y es el mismo enlace siempre — regenerarlo lo invalida, como revocar).
//   · El profesional marca huecos libres en su agenda (citas con paciente = null y reservable = true,
//     creadas desde el formulario "Nueva cita" de IASC marcando la casilla correspondiente). No se creó
//     una tabla nueva: son filas de citas normales, solo que sin paciente y abiertas a reserva pública.
//   · Esta página, SIN LOGIN:
//       1. Llama a la función de Supabase huecos_por_enlace(token): devuelve los huecos reservables,
//          sin paciente, en el futuro, de ESE profesional (el token no filtra por nada más).
//       2. Los agrupa por día y pinta un botón por hora. Si no hay ninguno, lo dice y no pide nada más.
//       3. Al elegir un hueco, pide nombre (obligatorio) y un contacto (teléfono o email, opcional pero
//          recomendado) en un formulario corto, y llama a reservar_hueco(token, hueco, nombre, contacto).
//       4. El servidor (función con security definer) vuelve a comprobar que el hueco sigue libre
//          (bloqueo de fila), crea el paciente con ese nombre/contacto bajo ese profesional y asigna
//          la cita. Si alguien se adelantó, da error "ya no está disponible" y la página recarga la lista.
//       5. Mensaje final de confirmación con fecha y hora. Sin cuenta, sin cobro, sin vídeollamada,
//          igual que el resto del proyecto. Nunca se pide ni se muestra el motivo de consulta aquí.
//   · Igual que en los test: la persona no ve nada del profesional aparte de sus huecos libres (no ve
//     nombres de otros pacientes, ni cuántas citas tiene, ni nada que no sea "estos huecos están libres").
(function () {
  "use strict";
  var m = /[?&]t=([0-9a-fA-F]{32,64})\b/.exec(location.search);
  var raiz = document.getElementById("reserva");
  var cfg = window.IASC_CONFIG;

  function pintar(html) { raiz.innerHTML = html; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fechaDia(t) { return new Date(t).toLocaleDateString("es-ES", { weekday: "long", day: "2-digit", month: "long", timeZone: "Europe/Madrid" }); }
  function horaDe(t) { return new Date(t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }); }

  function aviso(titulo, texto) {
    pintar('<h1>' + esc(titulo) + "</h1><p>" + esc(texto) + "</p>");
  }

  if (!m) { aviso("Enlace de reserva", "Falta el código del enlace. Pide uno nuevo a tu profesional."); return; }
  if (!cfg || !window.supabase) { aviso("No disponible", "Esta página no está conectada al servidor."); return; }
  var token = m[1].toLowerCase();
  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } });

  function cargarHuecos() {
    pintar("<h1>Reservar una cita</h1><p>Cargando huecos disponibles…</p>");
    sb.rpc("huecos_por_enlace", { p_token: token }).then(function (r) {
      if (r.error) { aviso("No se pudo abrir", "Revisa que el enlace esté completo y que tengas conexión."); return; }
      pintarHuecos(r.data || []);
    });
  }

  function pintarHuecos(huecos) {
    if (!huecos.length) { pintar('<h1>Reservar una cita</h1><p>Ahora mismo no hay huecos libres. Vuelve a mirar más adelante o pide uno directamente a tu profesional.</p>'); return; }
    var porDia = {}, orden = [];
    huecos.forEach(function (h) {
      var d = new Date(h.inicio); var clave = d.toDateString();
      if (!porDia[clave]) { porDia[clave] = { fecha: h.inicio, items: [] }; orden.push(clave); }
      porDia[clave].items.push(h);
    });
    var html = "<h1>Reservar una cita</h1><p>Elige un hueco libre.</p>";
    orden.forEach(function (clave) {
      var dia = porDia[clave];
      html += '<div class="dia"><h3>' + esc(fechaDia(dia.fecha)) + '</h3><div class="huecos">' +
        dia.items.map(function (h) { return '<button class="hueco" data-id="' + h.id + '" data-h="' + esc(horaDe(h.inicio)) + '" data-f="' + esc(fechaDia(h.inicio)) + '">' + esc(horaDe(h.inicio)) + "</button>"; }).join("") +
        "</div></div>";
    });
    pintar(html);
    raiz.querySelectorAll(".hueco").forEach(function (b) {
      b.addEventListener("click", function () { pintarFormulario(b.getAttribute("data-id"), b.getAttribute("data-f"), b.getAttribute("data-h")); });
    });
  }

  function pintarFormulario(idHueco, fechaTxt, horaTxt) {
    pintar('<h1>Reservar una cita</h1><p><b>' + esc(fechaTxt) + " a las " + esc(horaTxt) + '</b></p>' +
      '<form id="f-reserva"><label><span>Tu nombre</span><input id="r-nombre" maxlength="40" required></label>' +
      '<label><span>Teléfono o email (opcional, para avisarte de cambios)</span><input id="r-contacto" maxlength="100"></label>' +
      '<button class="pri" type="submit" style="width:100%">Confirmar reserva</button>' +
      '<button type="button" id="r-volver" style="width:100%;margin-top:8px">← Elegir otro hueco</button></form>');
    document.getElementById("r-volver").addEventListener("click", cargarHuecos);
    document.getElementById("f-reserva").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var nombre = document.getElementById("r-nombre").value.trim();
      var contacto = document.getElementById("r-contacto").value.trim();
      if (!nombre) return;
      var boton = ev.target.querySelector("button.pri"); boton.disabled = true; boton.textContent = "Reservando…";
      sb.rpc("reservar_hueco", { p_token: token, p_cita: idHueco, p_nombre: nombre, p_contacto: contacto }).then(function (r) {
        if (r.error) {
          pintar('<h1>No se pudo reservar</h1><p>' + esc(/ya no está disponible/.test(r.error.message) ? "Alguien se te ha adelantado con este hueco." : "Inténtalo de nuevo en un momento.") + '</p><button id="r-reintentar">Ver huecos libres</button>');
          document.getElementById("r-reintentar").addEventListener("click", cargarHuecos);
          return;
        }
        pintar('<h1>Reserva confirmada</h1><p>Tu cita queda para <b>' + esc(fechaTxt) + " a las " + esc(horaTxt) + '</b>. Gracias, ' + esc(nombre) + ".</p>");
      });
    });
  }

  cargarHuecos();
})();
