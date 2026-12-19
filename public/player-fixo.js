// Player fixo da Radiooliveira2015 em todas as páginas públicas.
// - A barra fica fixa embaixo em todas as páginas (início, vídeos, fotos,
//   TikTok/Kwai e privacidade), sempre com o mesmo visual da página inicial.
// - Ao clicar numa página interna, ela abre por cima (sem recarregar a
//   página de baixo), então a música NÃO para de tocar ao navegar.
// - Sem autoplay: só volta a tocar sozinho se a pessoa já estava ouvindo
//   e trocou de página (estado guardado na sessão).
(function () {
  'use strict';
  var PAGINAS = ['/videos', '/tiktok-kwai', '/fotos', '/privacidade'];
  var CHAVE_TOCANDO = 'ro2015_tocando';
  var CHAVE_VOLUME = 'ro2015_volume';

  function guarda(chave, valor) { try { sessionStorage.setItem(chave, valor); } catch (e) {} }
  function le(chave) { try { return sessionStorage.getItem(chave); } catch (e) { return null; } }
  function caminhoDe(href) {
    try { return new URL(href, location.href).pathname.replace(/\/+$/, '') || '/'; }
    catch (e) { return null; }
  }

  // Dentro da página aberta por cima: avisa a página de baixo para trocar
  // de página/fechar, sem recarregar nada (a música continua).
  if (window.top !== window.self) {
    document.addEventListener('click', function (ev) {
      var a = ev.target.closest && ev.target.closest('a[href]');
      if (!a || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      var caminho = caminhoDe(a.getAttribute('href'));
      if (caminho === '/' || PAGINAS.indexOf(caminho) >= 0) {
        ev.preventDefault();
        try { window.parent.postMessage({ roNav: caminho }, location.origin); } catch (e) {}
      }
    }, true);
    return;
  }

  var barraExistente = document.querySelector('.barra-player');
  var audio = document.getElementById('audio');
  var btn = document.getElementById('btnPlayBarra');
  var textoMusica = document.getElementById('barraTocando');
  var tocando = false;

  if (!barraExistente) {
    // Página interna: cria a mesma barra fixa da página inicial.
    var estilo = document.createElement('style');
    estilo.textContent =
      '.barra-player{position:fixed;left:0;right:0;bottom:0;background:rgba(20,3,44,.97);border-top:1px solid rgba(255,255,255,.14);padding:10px 14px;display:flex;align-items:center;gap:12px;z-index:9999;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
      '.barra-player .btn-barra{width:56px;height:56px;border-radius:50%;border:none;background:#ffc21c;color:#2a1500;font-size:1.3rem;cursor:pointer;flex:none;display:flex;align-items:center;justify-content:center;padding-left:4px}' +
      '.barra-player .btn-barra.pausando{padding-left:0}' +
      '.barra-player .mini-logo{height:44px;width:auto;flex:none}' +
      '.barra-player .info{overflow:hidden;flex:1;min-width:0;color:#fff}' +
      '.barra-player .info .vivo{color:#ffc21c;font-weight:800;letter-spacing:1px;font-size:.85rem;white-space:nowrap}' +
      '.barra-player .info .vivo .ponto{display:inline-block;width:8px;height:8px;border-radius:50%;background:#ff3b30;margin-right:6px;animation:roPulsa 1.4s infinite}' +
      '@keyframes roPulsa{0%,100%{opacity:1}50%{opacity:.25}}' +
      '.barra-player .info .musica{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.barra-player .vol{flex:none;display:flex;align-items:center;gap:6px;color:#fff}' +
      '.barra-player .vol input{width:90px;accent-color:#ffc21c}' +
      '@media(max-width:640px){.barra-player .mini-logo{display:none}.barra-player .vol{display:none}}' +
      'body{padding-bottom:96px!important}';
    document.head.appendChild(estilo);

    var barra = document.createElement('div');
    barra.className = 'barra-player';
    barra.innerHTML =
      '<button class="btn-barra" id="btnPlayBarra" aria-label="Ouvir a rádio">▶</button>' +
      '<img class="mini-logo" src="/ro2015-logo.png" alt="">' +
      '<div class="info"><div class="vivo"><span class="ponto"></span>AO VIVO</div>' +
      '<div class="musica" id="barraTocando">Radiooliveira2015 ao vivo</div></div>' +
      '<label class="vol">🔊<input type="range" id="volumeBarra" min="0" max="100" value="90" aria-label="Volume"></label>';
    document.body.appendChild(barra);

    audio = document.createElement('audio');
    audio.id = 'audio';
    audio.preload = 'none';
    document.body.appendChild(audio);

    btn = document.getElementById('btnPlayBarra');
    textoMusica = document.getElementById('barraTocando');
    var volumeBarra = document.getElementById('volumeBarra');
    var volGuardado = parseFloat(le(CHAVE_VOLUME));
    if (!isNaN(volGuardado)) volumeBarra.value = Math.round(volGuardado * 100);

    function pintaBotao() {
      btn.textContent = tocando ? '⏸' : '▶';
      btn.classList.toggle('pausando', tocando);
      btn.setAttribute('aria-label', tocando ? 'Pausar a rádio' : 'Ouvir a rádio');
    }
    function toca() {
      if (window.RadioApp) { // dentro do aplicativo: quem toca é o app
        RadioApp.play(); tocando = true; guarda(CHAVE_TOCANDO, '1'); pintaBotao(); return;
      }
      audio.src = '/radio.mp3?t=' + Date.now();
      audio.volume = volumeBarra.value / 100;
      var p = audio.play();
      if (p && p.catch) p.catch(function () { tocando = false; pintaBotao(); });
      tocando = true; guarda(CHAVE_TOCANDO, '1'); pintaBotao();
    }
    function pausa() {
      if (window.RadioApp) { RadioApp.pause(); }
      else { audio.pause(); audio.removeAttribute('src'); audio.load(); }
      tocando = false; guarda(CHAVE_TOCANDO, '0'); pintaBotao();
    }
    pintaBotao();
    btn.onclick = function () { tocando ? pausa() : toca(); };
    volumeBarra.oninput = function () {
      var v = volumeBarra.value / 100;
      guarda(CHAVE_VOLUME, String(v));
      audio.volume = v;
      if (window.RadioApp && RadioApp.isPlaying && RadioApp.isPlaying()) RadioApp.setVolume(v);
    };
    audio.addEventListener('error', function () {
      if (tocando) { tocando = false; guarda(CHAVE_TOCANDO, '0'); pintaBotao(); }
    });

    // Nome da música na barra, igual à página inicial.
    function atualizaAgora() {
      fetch('/api/agora').then(function (r) { return r.json(); }).then(function (j) {
        textoMusica.textContent = (j.artista ? j.artista + ' - ' : '') + (j.musica || 'Radiooliveira2015 ao vivo');
      }).catch(function () {});
    }
    atualizaAgora(); setInterval(atualizaAgora, 15000);

    // Já estava ouvindo e trocou de página: continua tocando.
    // (Quem nunca apertou o play não ouve nada sozinho.)
    if (le(CHAVE_TOCANDO) === '1') toca();
  } else {
    // Página inicial: a barra e o player já existem, não mexe neles.
    // Só guarda o estado para as outras páginas continuarem do mesmo jeito.
    barraExistente.style.zIndex = '9999';
    setInterval(function () {
      var tocandoAgora = false;
      if (window.RadioApp && RadioApp.isPlaying) { try { tocandoAgora = !!RadioApp.isPlaying(); } catch (e) {} }
      else if (audio) tocandoAgora = !audio.paused && !audio.ended;
      guarda(CHAVE_TOCANDO, tocandoAgora ? '1' : '0');
      var vol = document.getElementById('volume');
      if (vol) guarda(CHAVE_VOLUME, String(vol.value / 100));
    }, 1000);
    // Voltou para o início ouvindo: continua (aperta o play da própria
    // página, para os botões ficarem certos). Sem autoplay para quem
    // chegou agora: só retoma se já estava tocando nesta sessão.
    var volGuardado = parseFloat(le(CHAVE_VOLUME));
    var slider = document.getElementById('volume');
    if (slider && !isNaN(volGuardado)) {
      slider.value = Math.round(volGuardado * 100);
      slider.dispatchEvent(new Event('input'));
    }
    if (le(CHAVE_TOCANDO) === '1' && btn) {
      var jaTocando = false;
      try { jaTocando = !!(window.RadioApp && RadioApp.isPlaying && RadioApp.isPlaying()); } catch (e) {}
      if (!jaTocando) setTimeout(function () { btn.click(); }, 300);
    }
  }

  // ---- navegação sem parar a música ----
  // A página interna abre por cima, numa moldura; a barra fixa (e o áudio)
  // ficam na página de baixo, tocando sem interrupção.
  var moldura = null, fecharBtn = null, pilha = 0;
  function alturaBarra() {
    var b = document.querySelector('.barra-player');
    return b ? b.offsetHeight : 76;
  }
  function abrePagina(caminho, empurra) {
    if (!moldura) {
      moldura = document.createElement('iframe');
      moldura.id = 'roPaginaPorCima';
      moldura.title = 'Página da Radiooliveira2015';
      moldura.style.cssText = 'position:fixed;left:0;right:0;top:0;width:100%;border:0;z-index:9000;background:#24054a';
      document.body.appendChild(moldura);
      fecharBtn = document.createElement('button');
      fecharBtn.textContent = '✕ Fechar';
      fecharBtn.setAttribute('aria-label', 'Fechar e voltar');
      fecharBtn.style.cssText = 'position:fixed;top:10px;right:10px;z-index:9500;background:rgba(20,3,44,.92);color:#ffd75e;border:1px solid rgba(255,194,28,.5);border-radius:40px;padding:10px 16px;font-weight:800;cursor:pointer;font-family:system-ui,sans-serif';
      fecharBtn.onclick = function () { history.go(-Math.max(1, pilha)); };
      document.body.appendChild(fecharBtn);
    }
    moldura.style.height = 'calc(100dvh - ' + alturaBarra() + 'px)';
    moldura.style.display = 'block';
    fecharBtn.style.display = 'block';
    if (moldura.getAttribute('src') !== caminho) moldura.setAttribute('src', caminho);
    document.body.style.overflow = 'hidden';
    if (empurra) { try { history.pushState({ roPagina: caminho }, '', caminho); pilha++; } catch (e) {} }
  }
  function fechaPagina() {
    if (moldura) moldura.style.display = 'none';
    if (fecharBtn) fecharBtn.style.display = 'none';
    document.body.style.overflow = '';
  }
  window.addEventListener('resize', function () {
    if (moldura && moldura.style.display !== 'none') {
      moldura.style.height = 'calc(100dvh - ' + alturaBarra() + 'px)';
    }
  });
  window.addEventListener('popstate', function (ev) {
    var caminho = ev.state && ev.state.roPagina;
    if (caminho && PAGINAS.indexOf(caminho) >= 0) { pilha = Math.max(1, pilha - 1); abrePagina(caminho, false); }
    else { pilha = 0; fechaPagina(); }
  });
  window.addEventListener('message', function (ev) {
    if (ev.origin !== location.origin || !ev.data || !ev.data.roNav) return;
    if (ev.data.roNav === '/') {
      // "Início" dentro da página por cima: se embaixo já é o início,
      // só fecha; se embaixo é outra página, vai para o início de verdade
      // (o estado guardado faz a música continuar lá).
      if ((location.pathname.replace(/\/+$/, '') || '/') === '/') {
        if (moldura && moldura.style.display !== 'none') history.go(-Math.max(1, pilha));
      } else {
        location.href = '/';
      }
    } else if (PAGINAS.indexOf(ev.data.roNav) >= 0) {
      abrePagina(ev.data.roNav, true);
    }
  });
  document.addEventListener('click', function (ev) {
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
    var a = ev.target.closest && ev.target.closest('a[href]');
    if (!a || a.target === '_blank') return;
    var caminho = caminhoDe(a.getAttribute('href'));
    if (PAGINAS.indexOf(caminho) >= 0) {
      ev.preventDefault();
      abrePagina(caminho, true);
    } else if (moldura && moldura.style.display !== 'none' &&
               (a.getAttribute('href') || '').charAt(0) === '#') {
      // Âncora da página de baixo (ex.: "Pedir música" na barra) com a
      // página por cima aberta: fecha e rola até a parte pedida.
      ev.preventDefault();
      var alvo = a.getAttribute('href').slice(1);
      history.go(-Math.max(1, pilha));
      setTimeout(function () {
        var el = document.getElementById(alvo);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 350);
    }
    // "/" e âncoras (#pedido-secao etc.) seguem o caminho normal.
  }, true);
})();
