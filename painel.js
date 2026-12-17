"use strict";
/* Painel RO2015 STREAMING — módulo dentro do site (radiooliveira2015.com.br/painel).
   Serve o painel, guarda o login do Alex (hash em DATA_DIR/painel.json,
   separado da Área do Alex) e faz proxy autenticado para a API do
   AzuraCast. A chave da API NUNCA fica no código nem no navegador: ela
   vem só da variável de ambiente AZURACAST_API_KEY. O código de
   segurança do primeiro acesso/recuperação vem de PAINEL_CODIGO.
   Sem link público no site: só o Alex entra, igual à Área. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PAINEL_CODIGO = process.env.PAINEL_CODIGO || "";
const AZURA_URL = (process.env.AZURACAST_URL || "https://perch-26293.masterdaweb.net").replace(/\/$/, "");
const AZURA_KEY = process.env.AZURACAST_API_KEY || "";
const STATION_ID = process.env.AZURACAST_STATION_ID || "1";
const SHORT_NAME = process.env.AZURACAST_SHORT_NAME || "radiooliveira2015_";
const DB_FILE = path.join(DATA_DIR, "painel.json");
const APP_FILE = path.join(DATA_DIR, "app.json");
const LOG_FILE = path.join(DATA_DIR, "painel-log.json");
const MAX_UPLOAD = 60 * 1024 * 1024; // 60 MB por música
const STREAM_URL = AZURA_URL + "/listen/" + SHORT_NAME + "/radio.mp3";

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------- banco simples em arquivo (volume) ---------- */
function lerDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
  catch { return { conta: null, sessoes: {}, tentativas: {} }; }
}
function salvarDB(db) {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
let db = lerDB();

/* Registro do painel (Logs Painel): ações reais feitas aqui dentro */
function logPainel(texto) {
  try {
    let logs = [];
    try { logs = JSON.parse(fs.readFileSync(LOG_FILE, "utf8")); } catch {}
    if (!Array.isArray(logs)) logs = [];
    logs.unshift({ quando: new Date().toISOString(), texto });
    fs.writeFileSync(LOG_FILE, JSON.stringify(logs.slice(0, 200), null, 2));
  } catch {}
}

/* ---------- Central de Apps: o que o Alex edita no painel ----------
   Nome, slogan, textos, logo, cores e layout do player web ficam em
   DATA_DIR/app.json e aparecem na página pública /app (link de
   instalação + QR). O APK continua sendo o arquivo do site; editar
   aqui muda a página do app na hora, sem gerar arquivo novo. */
const LAYOUTS_APP = [
  { id: "classico", nome: "01 · Clássico", descricao: "Roxo e dourado, logo redonda no meio" },
  { id: "escuro", nome: "02 · Escuro", descricao: "Fundo preto, play grande e neon" },
  { id: "claro", nome: "03 · Claro", descricao: "Fundo branco, limpo e leve" },
  { id: "dourado", nome: "04 · Dourado", descricao: "Preto com dourado, cara de festa" },
  { id: "verde", nome: "05 · Verde", descricao: "Verde escuro, sertanejo raiz" },
  { id: "minimalista", nome: "06 · Minimalista", descricao: "Só o nome, o play e mais nada" }
];
const APP_PADRAO = {
  nome: "Radiooliveira2015",
  slogan: "A melhor web rádio do Brasil — sertanejo o dia todo",
  descricao: "Ouça a Radiooliveira2015 no celular, peça sua música e fique por dentro da programação.",
  layout: "classico",
  cor: "#5b2a86",
  cor2: "#f5b301",
  logoUrl: "",
  whatsapp: "",
  textoBotao: "Baixar o aplicativo",
  atualizadoEm: null
};
function lerApp() {
  try {
    const lido = JSON.parse(fs.readFileSync(APP_FILE, "utf8"));
    const app = Object.assign({}, APP_PADRAO, lido);
    if (!LAYOUTS_APP.some(l => l.id === app.layout)) app.layout = "classico";
    return app;
  } catch { return Object.assign({}, APP_PADRAO); }
}
function salvarApp(app) {
  const tmp = APP_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(app, null, 2));
  fs.renameSync(tmp, APP_FILE);
}
function textoLimpo(v, max) {
  return String(v === undefined || v === null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}
function corValida(v, padrao) {
  return /^#[0-9a-fA-F]{6}$/.test(String(v || "")) ? String(v).toLowerCase() : padrao;
}
function origemDoPedido(req) {
  const host = String(req.headers.host || "radiooliveira2015.com.br");
  const proto = String(req.headers["x-forwarded-proto"] || "").includes("https") || !/^(localhost|127\.)/.test(host)
    ? "https" : "http";
  return proto + "://" + host;
}

/* ---------- senha com hash (scrypt) ---------- */
function hashSenha(senha) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(senha, salt, 64).toString("hex");
  return salt + ":" + hash;
}
function conferirSenha(senha, guardado) {
  if (!guardado || !guardado.includes(":")) return false;
  const [salt, hash] = guardado.split(":");
  const teste = crypto.scryptSync(senha, salt, 64);
  const esperado = Buffer.from(hash, "hex");
  return teste.length === esperado.length && crypto.timingSafeEqual(teste, esperado);
}
function novoToken() { return crypto.randomBytes(32).toString("hex"); }
function hashToken(t) { return crypto.createHash("sha256").update(t).digest("hex"); }

function criarSessao(req, res) {
  const token = novoToken();
  db.sessoes[hashToken(token)] = { criado: Date.now() };
  salvarDB(db);
  const https = process.env.NODE_ENV === "production" ||
    String(req.headers["x-forwarded-proto"] || "").includes("https");
  res.setHeader("Set-Cookie",
    "painel_sessao=" + token + "; HttpOnly; Path=/painel; SameSite=Lax; Max-Age=" + (30 * 24 * 3600) +
    (https ? "; Secure" : ""));
}
function sessaoValida(req) {
  const cookie = req.headers.cookie || "";
  const m = cookie.match(/painel_sessao=([a-f0-9]{64})/);
  if (!m) return false;
  const s = db.sessoes[hashToken(m[1])];
  return !!(s && Date.now() - s.criado < 30 * 24 * 3600 * 1000);
}

/* ---------- respostas ---------- */
function json(res, status, obj) {
  const corpo = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(corpo);
}
function lerCorpo(req, limite) {
  return new Promise((resolve, reject) => {
    const partes = []; let total = 0;
    req.on("data", c => {
      total += c.length;
      if (total > limite) { reject(new Error("arquivo grande demais")); req.destroy(); return; }
      partes.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(partes)));
    req.on("error", reject);
  });
}
async function lerJSON(req) {
  const buf = await lerCorpo(req, 1024 * 1024);
  if (!buf.length) return {};
  return JSON.parse(buf.toString("utf8"));
}

/* ---------- proxy AzuraCast ---------- */
async function azura(metodo, rota, corpo) {
  if (!AZURA_KEY) {
    const e = new Error("A chave de ligação com o servidor ainda não foi colocada. Cole a chave AZURACAST_API_KEY no Railway para ativar esta função.");
    e.status = 503; throw e;
  }
  let r;
  try {
    r = await fetch(AZURA_URL + rota, {
      method: metodo,
      headers: { "X-API-Key": AZURA_KEY, "Content-Type": "application/json", "Accept": "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(30000)
    });
  } catch (err) {
    const e = new Error("Não consegui falar com o servidor da rádio agora. Tente de novo em instantes.");
    e.status = 502; throw e;
  }
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = { bruto: texto.slice(0, 500) }; }
  if (!r.ok) {
    const msg = (dados && (dados.message || dados.error)) || ("O servidor respondeu com erro " + r.status + ".");
    const e = new Error(msg); e.status = r.status >= 400 && r.status < 500 ? r.status : 502; throw e;
  }
  return dados;
}
const S = "/api/station/" + STATION_ID;

/* ---------- hora certa e vinhetas ----------
   A hora certa são 24 playlists "Hora Certa 00h".."Hora Certa 23h".
   As novas são once_per_x_songs (fala a cada X músicas, cada uma só na
   sua hora); as antigas once_per_hour (virada da hora) podem duplicar.
   A playlist "Vinhetas" também é once_per_x_songs. */
const RE_HORA_CERTA = /^hora certa (\d{2})h$/i;
const RE_VINHETAS = /^vinhetas$/i;
/* Campos editáveis da playlist (formulário/API do AzuraCast). Ao atualizar,
   buscamos a playlist e devolvemos estes campos como estão, mudando só o
   necessário — assim agendamento, tipo e opções nunca se perdem. */
const CAMPOS_PLAYLIST = [
  "name", "description", "type", "source", "order", "weight", "priority",
  "is_enabled", "is_jingle", "play_per_songs", "play_per_minutes",
  "play_per_hour_minute", "backend_options", "avoid_duplicates",
  "include_in_requests", "include_in_on_demand", "include_in_automation",
  "preserve_queue_on_restart", "remote_url", "remote_type", "remote_buffer",
  "remote_timeout", "schedule_items"
];
async function listarPlaylists() {
  const lista = await azura("GET", S + "/playlists");
  if (!Array.isArray(lista)) {
    const e = new Error("O servidor respondeu de um jeito inesperado ao listar as playlists.");
    e.status = 502; throw e;
  }
  return lista;
}
function classificarPlaylists(lista) {
  const hora = lista.filter(p => RE_HORA_CERTA.test(String(p.name || "").trim()));
  const novas = hora.filter(p => p.type === "once_per_x_songs");
  const antigas = hora.filter(p => p.type === "once_per_hour");
  const vinhetasTodas = lista.filter(p => RE_VINHETAS.test(String(p.name || "").trim()));
  const vinhetas = vinhetasTodas.find(p => p.type === "once_per_x_songs") || vinhetasTodas[0] || null;
  return { hora, novas, antigas, vinhetas };
}
function resumoFrequencia(playlists) {
  if (!playlists.length) return { frequencia: null, ligada: false, divergentes: false };
  const freqs = [...new Set(playlists.map(p => Number(p.play_per_songs) || 0))];
  return {
    frequencia: freqs.length === 1 ? freqs[0] : null,
    ligada: playlists.every(p => !!p.is_enabled),
    algumaLigada: playlists.some(p => !!p.is_enabled),
    divergentes: freqs.length > 1
  };
}
async function atualizarPlaylist(id, mudancas) {
  const atual = await azura("GET", S + "/playlist/" + id);
  const corpo = {};
  for (const campo of CAMPOS_PLAYLIST)
    if (atual && atual[campo] !== undefined) corpo[campo] = atual[campo];
  Object.assign(corpo, mudancas);
  return azura("PUT", S + "/playlist/" + id, corpo);
}
function lerFrequencia(b) {
  const frequencia = Number(b.frequencia);
  if (!Number.isInteger(frequencia) || frequencia < 1 || frequencia > 100) return null;
  return frequencia;
}

/* ---------- rotas da API do painel ---------- */
async function api(req, res, url) {
  const rota = url.pathname;

  if (rota === "/painel/api/status" && req.method === "GET") {
    return json(res, 200, {
      ok: true,
      contaCriada: !!db.conta,
      logado: sessaoValida(req),
      chaveLigada: !!AZURA_KEY,
      estacao: SHORT_NAME
    });
  }

  /* Primeiro acesso: cria a conta do Alex com o código de segurança */
  if (rota === "/painel/api/criar-conta" && req.method === "POST") {
    if (db.conta) return json(res, 409, { erro: "A conta já foi criada. Entre com sua porta/e-mail e senha." });
    if (!PAINEL_CODIGO) return json(res, 503, { erro: "O código de segurança (PAINEL_CODIGO) ainda não foi configurado no servidor." });
    const b = await lerJSON(req);
    const porta = String(b.porta || "").trim().toLowerCase();
    const senha = String(b.senha || "");
    if (!porta || senha.length < 6) return json(res, 400, { erro: "Preencha a porta/e-mail e uma senha com pelo menos 6 caracteres." });
    if (String(b.codigo || "") !== PAINEL_CODIGO) return json(res, 403, { erro: "Código de segurança errado. Confira o código que a Muse te passou." });
    db.conta = { porta, senhaHash: hashSenha(senha), criadaEm: new Date().toISOString() };
    salvarDB(db);
    criarSessao(req, res);
    logPainel("Conta do painel criada e primeiro acesso feito.");
    return json(res, 201, { ok: true, mensagem: "Conta criada. Bem-vindo ao painel RO2015 STREAMING!" });
  }

  if (rota === "/painel/api/entrar" && req.method === "POST") {
    if (!db.conta) return json(res, 409, { erro: "Primeiro acesso: crie sua conta com o código de segurança.", primeiroAcesso: true });
    const ip = req.socket.remoteAddress || "?";
    const t = db.tentativas[ip] || { n: 0, ate: 0 };
    if (t.ate > Date.now()) return json(res, 429, { erro: "Muitas tentativas. Espere 15 minutos e tente de novo." });
    const b = await lerJSON(req);
    const porta = String(b.porta || "").trim().toLowerCase();
    const senha = String(b.senha || "");
    if (porta !== db.conta.porta || !conferirSenha(senha, db.conta.senhaHash)) {
      t.n += 1;
      if (t.n >= 5) { t.ate = Date.now() + 15 * 60 * 1000; t.n = 0; }
      db.tentativas[ip] = t; salvarDB(db);
      return json(res, 401, { erro: "Porta/e-mail ou senha errados. Confira e tente de novo." });
    }
    delete db.tentativas[ip]; salvarDB(db);
    criarSessao(req, res);
    logPainel("Entrada no painel (" + porta + ").");
    return json(res, 200, { ok: true });
  }

  /* Recuperação: código de segurança + nova senha (nunca só e-mail) */
  if (rota === "/painel/api/recuperar" && req.method === "POST") {
    if (!db.conta) return json(res, 409, { erro: "Ainda não há conta criada neste painel." });
    if (!PAINEL_CODIGO) return json(res, 503, { erro: "O código de segurança (PAINEL_CODIGO) ainda não foi configurado no servidor." });
    const b = await lerJSON(req);
    if (String(b.codigo || "") !== PAINEL_CODIGO) return json(res, 403, { erro: "Código de segurança errado. Peça o código para a Muse no chat." });
    const senha = String(b.senha || "");
    if (senha.length < 6) return json(res, 400, { erro: "A nova senha precisa de pelo menos 6 caracteres." });
    db.conta.senhaHash = hashSenha(senha);
    db.sessoes = {};
    salvarDB(db);
    criarSessao(req, res);
    return json(res, 200, { ok: true, mensagem: "Senha trocada. Você já está dentro do painel." });
  }

  if (rota === "/painel/api/sair" && req.method === "POST") {
    const m = (req.headers.cookie || "").match(/painel_sessao=([a-f0-9]{64})/);
    if (m) { delete db.sessoes[hashToken(m[1])]; salvarDB(db); }
    res.setHeader("Set-Cookie", "painel_sessao=; HttpOnly; Path=/painel; Max-Age=0");
    return json(res, 200, { ok: true });
  }

  /* Now playing é público no AzuraCast; passa pelo proxy sem chave */
  if (rota === "/painel/api/agora" && req.method === "GET") {
    try {
      const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
        { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return json(res, 502, { erro: "O servidor da rádio não respondeu agora (" + r.status + ")." });
      return json(res, 200, await r.json());
    } catch {
      return json(res, 502, { erro: "Não consegui falar com o servidor da rádio agora." });
    }
  }

  /* Daqui pra baixo: só logado */
  if (!sessaoValida(req)) return json(res, 401, { erro: "Entre no painel para usar esta função." });

  try {
    if (rota === "/painel/api/pular" && req.method === "POST") {
      const resultado = await azura("POST", S + "/backend/skip");
      logPainel("Música pulada pelo painel.");
      return json(res, 200, { ok: true, resultado });
    }

    if (rota === "/painel/api/reiniciar" && req.method === "POST") {
      const b = await lerJSON(req);
      const alvo = { tudo: "/restart", autodj: "/backend/restart", streaming: "/frontend/restart" }[b.alvo || "tudo"];
      if (!alvo) return json(res, 400, { erro: "Alvo de reinício desconhecido." });
      return json(res, 200, { ok: true, resultado: await azura("POST", S + alvo) });
    }
    if (rota === "/painel/api/desligar" && req.method === "POST") {
      const b = await lerJSON(req);
      const alvo = { autodj: "/backend/stop", streaming: "/frontend/stop" }[b.alvo];
      if (!alvo) return json(res, 400, { erro: "Diga o que desligar: autodj ou streaming." });
      return json(res, 200, { ok: true, resultado: await azura("POST", S + alvo) });
    }
    if (rota === "/painel/api/ligar" && req.method === "POST") {
      const b = await lerJSON(req);
      const alvo = { autodj: "/backend/start", streaming: "/frontend/start" }[b.alvo];
      if (!alvo) return json(res, 400, { erro: "Diga o que ligar: autodj ou streaming." });
      return json(res, 200, { ok: true, resultado: await azura("POST", S + alvo) });
    }
    if (rota === "/painel/api/status-servidor" && req.method === "GET")
      return json(res, 200, await azura("GET", S + "/status"));

    if (rota === "/painel/api/playlists" && req.method === "GET")
      return json(res, 200, await azura("GET", S + "/playlists"));
    if (rota === "/painel/api/playlists" && req.method === "POST") {
      const b = await lerJSON(req);
      const nome = String(b.nome || "").trim();
      if (!nome) return json(res, 400, { erro: "Dê um nome para a playlist." });
      return json(res, 201, await azura("POST", S + "/playlists", { name: nome }));
    }
    const mPlaylist = rota.match(/^\/api\/painel\/playlists\/(\d+)\/(toggle|reshuffle)$/);
    if (mPlaylist && req.method === "POST")
      return json(res, 200, await azura("POST", S + "/playlist/" + mPlaylist[1] + "/" + mPlaylist[2]));

    /* Hora certa e vinhetas: leitura da frequência atual */
    if (rota === "/painel/api/hora-certa-vinhetas" && req.method === "GET") {
      const { novas, antigas, vinhetas } = classificarPlaylists(await listarPlaylists());
      const hc = resumoFrequencia(novas);
      return json(res, 200, {
        horaCerta: {
          encontradas: novas.length,
          antigas: antigas.length,
          frequencia: hc.frequencia,
          ligada: hc.ligada,
          algumaLigada: !!hc.algumaLigada,
          divergentes: hc.divergentes
        },
        vinhetas: vinhetas ? {
          encontrada: true,
          frequencia: Number(vinhetas.play_per_songs) || 0,
          ligada: !!vinhetas.is_enabled
        } : { encontrada: false, frequencia: null, ligada: false }
      });
    }

    /* Mudar frequência/ligar-desligar a hora certa (as 24 playlists novas) */
    if (rota === "/painel/api/hora-certa" && req.method === "POST") {
      const b = await lerJSON(req);
      const frequencia = lerFrequencia(b);
      if (frequencia === null)
        return json(res, 400, { erro: "Escolha a cada quantas músicas a hora certa fala (de 1 a 100)." });
      const ligada = b.ligada !== false;
      const { novas } = classificarPlaylists(await listarPlaylists());
      if (!novas.length)
        return json(res, 409, { erro: "Não achei as playlists novas da hora certa (a cada X músicas) no servidor. Importe primeiro o arquivo da hora certa a cada 5 músicas." });
      let feitas = 0; const falhas = [];
      for (const p of novas) {
        try {
          await atualizarPlaylist(p.id, { type: "once_per_x_songs", play_per_songs: frequencia, is_enabled: ligada });
          feitas++;
        } catch (err) { falhas.push(p.name + ": " + err.message); }
      }
      if (falhas.length)
        return json(res, 502, {
          erro: "Consegui atualizar " + feitas + " de " + novas.length + " playlists da hora certa. Falhou: " + falhas.join(" · "),
          atualizadas: feitas, total: novas.length
        });
      return json(res, 200, {
        ok: true, atualizadas: feitas, frequencia, ligada,
        mensagem: ligada
          ? "Hora certa salva: fala a cada " + frequencia + " músicas."
          : "Hora certa desligada. A frequência ficou guardada em " + frequencia + " músicas."
      });
    }

    /* Limpeza: apaga SÓ as Hora Certa antigas (once_per_hour) que já têm
       substituta nova com o mesmo nome. Nunca mexe em grade nem Vinhetas. */
    if (rota === "/painel/api/hora-certa/arrumar" && req.method === "POST") {
      const b = await lerJSON(req);
      if (b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para apagar as playlists antigas da hora certa." });
      const { novas, antigas } = classificarPlaylists(await listarPlaylists());
      if (!antigas.length)
        return json(res, 200, { ok: true, apagadas: 0, mensagem: "Não há playlists antigas da hora certa. Está tudo arrumado." });
      const nomesNovos = new Set(novas.map(p => String(p.name).trim().toLowerCase()));
      const paraApagar = antigas.filter(p => nomesNovos.has(String(p.name).trim().toLowerCase()));
      const mantidas = antigas.length - paraApagar.length;
      if (!paraApagar.length)
        return json(res, 409, { erro: "As playlists antigas ainda não têm substituta nova no servidor, então não apaguei nada. Importe primeiro o arquivo da hora certa a cada 5 músicas." });
      let apagadas = 0; const falhas = [];
      for (const p of paraApagar) {
        try { await azura("DELETE", S + "/playlist/" + p.id); apagadas++; }
        catch (err) { falhas.push(p.name + ": " + err.message); }
      }
      if (falhas.length)
        return json(res, 502, {
          erro: "Apaguei " + apagadas + " de " + paraApagar.length + " playlists antigas. Falhou: " + falhas.join(" · "),
          apagadas, total: paraApagar.length
        });
      return json(res, 200, {
        ok: true, apagadas, mantidas,
        mensagem: "Pronto: apaguei " + apagadas + " playlists antigas da hora certa (virada da hora)." +
          (mantidas ? " Mantive " + mantidas + " sem substituta nova." : " Ficaram só as novas, a cada X músicas.")
      });
    }

    /* Mudar frequência/ligar-desligar as vinhetas */
    if (rota === "/painel/api/vinhetas" && req.method === "POST") {
      const b = await lerJSON(req);
      const frequencia = lerFrequencia(b);
      if (frequencia === null)
        return json(res, 400, { erro: "Escolha a cada quantas músicas a vinheta toca (de 1 a 100)." });
      const ligada = b.ligada !== false;
      const { vinhetas } = classificarPlaylists(await listarPlaylists());
      if (!vinhetas)
        return json(res, 409, { erro: "Não achei a playlist \"Vinhetas\" no servidor." });
      await atualizarPlaylist(vinhetas.id, { type: "once_per_x_songs", play_per_songs: frequencia, is_enabled: ligada });
      return json(res, 200, {
        ok: true, frequencia, ligada,
        mensagem: ligada
          ? "Vinhetas salvas: toca uma a cada " + frequencia + " músicas."
          : "Vinhetas desligadas. A frequência ficou guardada em " + frequencia + " músicas."
      });
    }

    if (rota === "/painel/api/arquivos" && req.method === "GET") {
      const dir = url.searchParams.get("pasta") || "";
      const q = dir ? "?currentDirectory=" + encodeURIComponent(dir) : "";
      return json(res, 200, await azura("GET", S + "/files/list" + q));
    }
    if (rota === "/painel/api/pastas" && req.method === "GET")
      return json(res, 200, await azura("GET", S + "/files/directories"));

    if (rota === "/painel/api/ouvintes" && req.method === "GET")
      return json(res, 200, await azura("GET", S + "/listeners"));

    /* Audiência do dashboard: conexões hoje, pico do dia, tempo médio de
       escuta, gráfico por dia e armazenamento — tudo de relatórios reais
       do servidor (reports/overview/*, history, quota). O que a API não
       der volta null e a tela mostra "—", nunca número inventado. */
    if (rota === "/painel/api/audiencia" && req.method === "GET") {
      const dias = [7, 15, 30].includes(Number(url.searchParams.get("dias")))
        ? Number(url.searchParams.get("dias")) : 7;
      const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      const inicio = new Date(Date.now() - (dias - 1) * 86400000);
      const inicioTxt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(inicio);
      const qHoje = "?start=" + hoje + "&end=" + hoje;
      const qPeriodo = "?start=" + inicioTxt + "&end=" + hoje;
      const tentar = p => p.then(d => ({ ok: true, d })).catch(e => ({ ok: false, erro: e.message, status: e.status }));
      const [charts, porStream, historico, quota] = await Promise.all([
        tentar(azura("GET", S + "/reports/overview/charts" + qPeriodo)),
        tentar(azura("GET", S + "/reports/overview/by-stream" + qHoje)),
        tentar(azura("GET", S + "/history" + qHoje)),
        tentar(azura("GET", S + "/quota"))
      ]);
      if (!charts.ok && !porStream.ok && !historico.ok && !quota.ok) {
        const e = new Error(charts.erro || "Não consegui ler os relatórios do servidor agora.");
        e.status = charts.status || 502; throw e;
      }
      /* Gráfico: ouvintes únicos por dia (daily.metrics[0].data = [{x,y}]) */
      let grafico = null;
      const serie = charts.ok && charts.d && charts.d.daily && charts.d.daily.metrics &&
        charts.d.daily.metrics[0] && charts.d.daily.metrics[0].data;
      if (Array.isArray(serie)) {
        grafico = serie.map(p => ({
          dia: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(p.x)),
          ouvintes: Number(p.y) || 0
        }));
      }
      /* Conexões hoje + tempo médio: relatório por stream soma ouvintes
         únicos e segundos conectados de hoje */
      let conexoesHoje = null, tempoMedioSeg = null;
      const linhas = porStream.ok && porStream.d && Array.isArray(porStream.d.all) ? porStream.d.all : null;
      if (linhas) {
        const ouv = linhas.reduce((t, l) => t + (Number(l.listeners) || 0), 0);
        const seg = linhas.reduce((t, l) => t + (Number(l.connected_seconds) || 0), 0);
        conexoesHoje = ouv;
        /* Sanidade: ninguém escuta mais do que o dia já durou. Se a conta
           passar disso, o relatório veio estranho e mostramos "—" honesto
           em vez de um número absurdo tipo 222 h. */
        const agoraSP = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
        const segDoDia = agoraSP.getHours() * 3600 + agoraSP.getMinutes() * 60 + agoraSP.getSeconds();
        const media = ouv > 0 ? Math.round(seg / ouv) : null;
        tempoMedioSeg = (media !== null && media <= Math.max(segDoDia, 3600)) ? media : null;
      }
      /* Pico do dia: maior nº de ouvintes no início/fim de cada música de hoje */
      let picoHoje = null;
      if (historico.ok && Array.isArray(historico.d) && historico.d.length) {
        picoHoje = historico.d.reduce((m, h) =>
          Math.max(m, Number(h.listeners_start) || 0, Number(h.listeners_end) || 0), 0);
      }
      return json(res, 200, {
        dias, conexoesHoje, picoHoje, tempoMedioSeg, grafico,
        armazenamento: quota.ok ? quota.d : null,
        avisos: [charts, porStream, historico, quota].filter(r => !r.ok).map(r => r.erro)
      });
    }

    /* Central de Apps: ler e salvar o que o Alex edita */
    if (rota === "/painel/api/app" && req.method === "GET") {
      return json(res, 200, {
        app: lerApp(),
        layouts: LAYOUTS_APP,
        linkInstalacao: origemDoPedido(req) + "/app",
        apk: "/Radiooliveira2015.apk"
      });
    }
    if (rota === "/painel/api/app" && req.method === "POST") {
      const b = await lerJSON(req);
      const atual = lerApp();
      const nome = textoLimpo(b.nome, 60);
      if (!nome) return json(res, 400, { erro: "Dê um nome para o app." });
      const logoUrl = textoLimpo(b.logoUrl, 500);
      if (logoUrl && !/^(https:\/\/|\/)/.test(logoUrl))
        return json(res, 400, { erro: "A logo precisa ser uma foto enviada aqui ou um endereço começando com https://" });
      const app = {
        nome,
        slogan: textoLimpo(b.slogan, 140),
        descricao: textoLimpo(b.descricao, 400),
        layout: LAYOUTS_APP.some(l => l.id === b.layout) ? b.layout : atual.layout,
        cor: corValida(b.cor, atual.cor),
        cor2: corValida(b.cor2, atual.cor2),
        logoUrl,
        whatsapp: textoLimpo(b.whatsapp, 20).replace(/\D/g, ""),
        textoBotao: textoLimpo(b.textoBotao, 40) || APP_PADRAO.textoBotao,
        atualizadoEm: new Date().toISOString()
      };
      salvarApp(app);
      logPainel("App editado na Central de Apps (layout " + app.layout + ").");
      return json(res, 200, {
        ok: true, app,
        mensagem: "App salvo! A página de instalação já está com as suas mudanças."
      });
    }
    /* Logo do app: foto enviada pelo Alex, guardada no volume */
    if (rota === "/painel/api/app/logo" && req.method === "POST") {
      const buf = await lerCorpo(req, 3 * 1024 * 1024);
      if (!buf.length) return json(res, 400, { erro: "A foto chegou vazia." });
      let ext = null;
      if (buf[0] === 0x89 && buf[1] === 0x50) ext = "png";
      else if (buf[0] === 0xff && buf[1] === 0xd8) ext = "jpg";
      else if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") ext = "webp";
      if (!ext) return json(res, 400, { erro: "Envie uma foto PNG, JPG ou WEBP." });
      for (const e of ["png", "jpg", "webp"]) {
        const velho = path.join(DATA_DIR, "app-logo." + e);
        if (e !== ext && fs.existsSync(velho)) fs.unlinkSync(velho);
      }
      fs.writeFileSync(path.join(DATA_DIR, "app-logo." + ext), buf);
      const app = lerApp();
      app.logoUrl = "/app/logo?v=" + Date.now();
      app.atualizadoEm = new Date().toISOString();
      salvarApp(app);
      return json(res, 201, { ok: true, app, mensagem: "Logo trocada! Já aparece na página do app." });
    }

    /* Desconectar Source (kick): derruba o locutor conectado; o AutoDJ
       volta sozinho. Se ninguém estiver ao vivo, o servidor avisa. */
    if (rota === "/painel/api/desconectar-source" && req.method === "POST") {
      const resultado = await azura("POST", S + "/backend/disconnect");
      return json(res, 200, {
        ok: true, resultado,
        mensagem: "Locutor desconectado. O AutoDJ assume a rádio."
      });
    }

    /* Dados reais da estação (só campos seguros, sem senha nenhuma) */
    if (rota === "/painel/api/estacao" && req.method === "GET") {
      const e = await azura("GET", S);
      const mounts = Array.isArray(e.mounts) ? e.mounts.map(m => ({
        nome: m.name, formato: m.format, bitrate: m.bitrate,
        padrao: !!m.is_default, url: m.url || null
      })) : [];
      return json(res, 200, {
        nome: e.name || null,
        nomeCurto: e.short_name || SHORT_NAME,
        descricao: e.description || null,
        genero: e.genre || null,
        site: e.url || null,
        fuso: e.timezone || null,
        backend: e.backend_type || null,
        frontend: e.frontend_type || null,
        mounts
      });
    }

    /* Frequência de uma playlist qualquer (ex.: Comerciais a cada X) */
    if (rota === "/painel/api/playlist-frequencia" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id);
      const frequencia = lerFrequencia(b);
      if (!id) return json(res, 400, { erro: "Escolha a playlist." });
      if (frequencia === null)
        return json(res, 400, { erro: "Escolha a cada quantas músicas ela toca (de 1 a 100)." });
      const ligada = b.ligada !== false;
      const atualizada = await atualizarPlaylist(id, {
        type: "once_per_x_songs", play_per_songs: frequencia, is_enabled: ligada
      });
      return json(res, 200, {
        ok: true, frequencia, ligada,
        mensagem: ligada
          ? "\"" + (atualizada.name || "Playlist") + "\" salva: toca a cada " + frequencia + " músicas."
          : "\"" + (atualizada.name || "Playlist") + "\" desligada."
      });
    }

    /* Locutores (streamers): listar e criar conta de locutor de verdade.
       A senha é digitada pelo Alex no painel e vai direto pro servidor
       dele; nunca fica guardada aqui nem volta na resposta. */
    if (rota === "/painel/api/locutores" && req.method === "GET") {
      const lista = await azura("GET", S + "/streamers");
      const locutores = (Array.isArray(lista) ? lista : []).map(l => ({
        id: l.id, usuario: l.username, nome: l.display_name, ativo: !!l.is_active
      }));
      return json(res, 200, { locutores, porta: 8005, servidor: AZURA_URL.replace(/^https?:\/\//, "") });
    }
    if (rota === "/painel/api/locutores" && req.method === "POST") {
      const b = await lerJSON(req);
      const usuario = textoLimpo(b.usuario, 40).toLowerCase().replace(/[^a-z0-9_.-]/g, "");
      const nome = textoLimpo(b.nome, 60);
      const senha = String(b.senha || "");
      if (!usuario || !nome) return json(res, 400, { erro: "Preencha o usuário e o nome do locutor." });
      if (senha.length < 6) return json(res, 400, { erro: "A senha do locutor precisa de pelo menos 6 caracteres." });
      const criado = await azura("POST", S + "/streamers", {
        username: usuario, display_name: nome, password: senha, is_active: true
      });
      return json(res, 201, {
        ok: true,
        locutor: { id: criado.id, usuario: criado.username, nome: criado.display_name },
        mensagem: "Locutor " + nome + " criado! Ele entra ao vivo com o usuário " + usuario + " na porta 8005."
      });
    }

    if (rota === "/painel/api/logs-painel" && req.method === "GET") {
      let logs = [];
      try { logs = JSON.parse(fs.readFileSync(LOG_FILE, "utf8")); } catch {}
      return json(res, 200, { logs: Array.isArray(logs) ? logs : [] });
    }

    /* Upload: navegador manda o arquivo cru; aqui vira o JSON que o
       AzuraCast espera em POST /station/{id}/files {path, file(base64)} */
    if (rota === "/painel/api/enviar-musica" && req.method === "POST") {
      const nome = path.basename(String(url.searchParams.get("nome") || "musica.mp3"));
      const pasta = String(url.searchParams.get("pasta") || "").replace(/\.\./g, "").replace(/^\/+|\/+$/g, "");
      if (!/\.(mp3|m4a|aac|ogg|flac|wav)$/i.test(nome))
        return json(res, 400, { erro: "Envie um arquivo de música (MP3, M4A, AAC, OGG, FLAC ou WAV)." });
      const buf = await lerCorpo(req, MAX_UPLOAD);
      if (!buf.length) return json(res, 400, { erro: "O arquivo chegou vazio." });
      const destino = pasta ? pasta + "/" + nome : nome;
      const resultado = await azura("POST", S + "/files", { path: destino, file: buf.toString("base64") });
      return json(res, 201, { ok: true, arquivo: resultado });
    }

    /* Atribuir arquivo(s) a playlist(s): PUT /station/{id}/file/{mediaId} */
    if (rota === "/painel/api/atribuir" && req.method === "POST") {
      const b = await lerJSON(req);
      const mediaId = Number(b.arquivoId);
      const playlists = (Array.isArray(b.playlists) ? b.playlists : []).map(Number).filter(n => n > 0);
      if (!mediaId || !playlists.length)
        return json(res, 400, { erro: "Escolha o arquivo e pelo menos uma playlist." });
      const atual = await azura("GET", S + "/file/" + mediaId);
      const atuais = (atual.playlists || []).map(p => (typeof p === "object" ? p.id : p));
      const todas = [...new Set([...atuais, ...playlists])];
      const resultado = await azura("PUT", S + "/file/" + mediaId, { playlists: todas });
      return json(res, 200, { ok: true, arquivo: resultado });
    }

    return json(res, 404, { erro: "Rota não encontrada." });
  } catch (err) {
    return json(res, err.status || 500, { erro: err.message || "Erro inesperado." });
  }
}

/* ---------- QR Code gerado aqui mesmo (sem serviço externo) ---------- */
/*
 * Gerador de QR Code em JavaScript puro (zero dependencias).
 * Modo byte (UTF-8), correcao de erro nivel M, versoes 1 a 10 automaticas.
 * Implementacao propria a partir da especificacao (ISO/IEC 18004):
 * campo de Galois GF(256) com polinomio primitivo 0x11D, Reed-Solomon,
 * blocos/intercalacao, mascara escolhida por penalidade (regras 1-4),
 * format info BCH(15,5) e version info BCH(18,6) para versao >= 7.
 *
 * Uso:
 *   const { qrSvg, qrMatriz } = require('./qr-ro2015.js');
 *   const svg = qrSvg('https://radiooliveira2015.com.br/app', { tamanho: 320 });
 *   const matriz = qrMatriz('texto'); // boolean[][], true = modulo preto
 */

// Tabela nivel M: [totalCodewords, ecPorBloco, [[numBlocos, dataPorBloco], ...]]
// Grupos 1 e 2 (blocos do grupo 2 tem 1 codeword de dados a mais).
const TABELA_M = [
  null,
  [26, 10, [[1, 16]]],            // v1
  [44, 16, [[1, 28]]],            // v2
  [70, 26, [[1, 44]]],            // v3
  [100, 18, [[2, 32]]],           // v4
  [134, 24, [[2, 43]]],           // v5
  [172, 16, [[4, 27]]],           // v6
  [196, 18, [[4, 31]]],           // v7
  [242, 22, [[2, 38], [2, 39]]],  // v8
  [292, 22, [[3, 36], [2, 37]]],  // v9
  [346, 26, [[4, 43], [1, 44]]],  // v10
];

// Centros dos padroes de alinhamento por versao.
const ALINHAMENTO = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30],
  [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

// Bits de resto (remainder bits) por versao.
const RESTO = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

/* ---------------- Galois GF(256) / Reed-Solomon ---------------- */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function () {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

// Polinomio gerador RS de grau n: produto de (x - alfa^i), i = 0..n-1.
function rsGerador(n) {
  let poli = [1];
  for (let i = 0; i < n; i++) {
    const prox = new Array(poli.length + 1).fill(0);
    for (let j = 0; j < poli.length; j++) {
      prox[j] ^= gfMul(poli[j], EXP[i]); // poli[j] * alfa^i
      prox[j + 1] ^= poli[j];            // poli[j] * x
    }
    poli = prox;
  }
  return poli; // coeficientes do menor para o maior grau; ultimo = 1
}

// Codewords de correcao para um bloco de dados.
function rsEc(dados, nEc) {
  const gen = rsGerador(nEc);
  const resto = new Array(nEc).fill(0);
  for (const byte of dados) {
    const fator = byte ^ resto.shift();
    resto.push(0);
    if (fator !== 0) {
      for (let i = 0; i < nEc; i++) {
        resto[i] ^= gfMul(gen[nEc - 1 - i], fator);
      }
    }
  }
  return resto;
}

/* ---------------- Codificacao dos dados ---------------- */

function totalDados(versao) {
  return TABELA_M[versao][2].reduce((s, [n, d]) => s + n * d, 0);
}

// Bits do cabecalho: modo (4) + contador (8 nas v1-9, 16 na v10, modo byte).
function bitsCabecalho(versao) {
  return 4 + (versao >= 10 ? 16 : 8);
}

function escolherVersao(nBytes) {
  for (let v = 1; v < TABELA_M.length; v++) {
    if (bitsCabecalho(v) + nBytes * 8 <= totalDados(v) * 8) return v;
  }
  throw new Error('Texto longo demais para QR nivel M ate a versao 10 (' + nBytes + ' bytes).');
}

// Fluxo final de codewords: dados intercalados + EC intercalado.
function codewordsFinais(bytes, versao) {
  const capacidade = totalDados(versao) * 8;
  const bits = [];
  const por = (valor, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((valor >>> i) & 1);
  };
  por(0b0100, 4); // modo byte
  por(bytes.length, versao >= 10 ? 16 : 8);
  for (const b of bytes) por(b, 8);
  // Terminador, alinhamento ao byte e bytes de preenchimento 0xEC/0x11.
  por(0, Math.min(4, capacidade - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < capacidade; pad ^= 0xec ^ 0x11) por(pad, 8);

  const dados = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    dados.push(b);
  }

  // Divide em blocos, calcula EC de cada um e intercala.
  const [, nEc, grupos] = TABELA_M[versao];
  const blocos = [];
  let pos = 0;
  for (const [nBlocos, porBloco] of grupos) {
    for (let i = 0; i < nBlocos; i++) {
      const bloco = dados.slice(pos, pos + porBloco);
      pos += porBloco;
      blocos.push({ dados: bloco, ec: rsEc(bloco, nEc) });
    }
  }
  const final = [];
  const maxDados = Math.max(...blocos.map((b) => b.dados.length));
  for (let i = 0; i < maxDados; i++) {
    for (const b of blocos) if (i < b.dados.length) final.push(b.dados[i]);
  }
  for (let i = 0; i < nEc; i++) {
    for (const b of blocos) final.push(b.ec[i]);
  }
  return final;
}

/* ---------------- Montagem da matriz ---------------- */

// Format info: 5 bits de dados (nivel M = 00 + mascara), BCH(15,5), XOR 0x5412.
function bitsFormato(mascara) {
  const dados = (0b00 << 3) | mascara;
  let resto = dados;
  for (let i = 0; i < 10; i++) {
    resto = (resto << 1) ^ (((resto >>> 9) & 1) * 0x537);
  }
  return ((dados << 10) | (resto & 0x3ff)) ^ 0x5412;
}

// Version info (v >= 7): 6 bits de versao, BCH(18,6) com gerador 0x1F25.
function bitsVersao(versao) {
  let resto = versao;
  for (let i = 0; i < 12; i++) {
    resto = (resto << 1) ^ (((resto >>> 11) & 1) * 0x1f25);
  }
  return (versao << 12) | (resto & 0xfff);
}

// Condicoes das 8 mascaras (r = linha, c = coluna).
const MASCARAS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// Constroi a matriz com uma mascara dada e devolve { matriz, tamanho }.
function montar(versao, codewords, mascara) {
  const tam = 17 + 4 * versao;
  const m = Array.from({ length: tam }, () => new Array(tam).fill(null));
  const por = (r, c, v) => { if (r >= 0 && r < tam && c >= 0 && c < tam) m[r][c] = v; };

  // Padroes localizadores (finder) com separador, nos 3 cantos.
  for (const [r0, c0] of [[0, 0], [0, tam - 7], [tam - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dentro = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const preto = dentro &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        por(r0 + dr, c0 + dc, preto);
      }
    }
  }

  // Linhas de temporizacao (timing).
  for (let i = 8; i < tam - 8; i++) {
    por(6, i, i % 2 === 0);
    por(i, 6, i % 2 === 0);
  }

  // Padroes de alinhamento (exceto onde sobrepoem os localizadores).
  const centros = ALINHAMENTO[versao];
  for (const r of centros) {
    for (const c of centros) {
      const sobreFinder =
        (r <= 8 && c <= 8) || (r <= 8 && c >= tam - 9) || (r >= tam - 9 && c <= 8);
      if (sobreFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          por(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserva das areas de format info (preenchidas ao final) e modulo escuro.
  for (let i = 0; i < 9; i++) {
    if (m[8][i] === null) m[8][i] = false;
    if (m[i][8] === null) m[i][8] = false;
  }
  for (let i = 0; i < 8; i++) {
    m[8][tam - 1 - i] = false;
    m[tam - 1 - i][8] = false;
  }
  m[tam - 8][8] = true; // modulo escuro fixo

  // Version info (v >= 7): dois blocos 6x3.
  if (versao >= 7) {
    const bits = bitsVersao(versao);
    for (let i = 0; i < 18; i++) {
      const v = ((bits >>> i) & 1) === 1;
      m[Math.floor(i / 3)][tam - 11 + (i % 3)] = v;
      m[tam - 11 + (i % 3)][Math.floor(i / 3)] = v;
    }
  }

  // Dados em zigue-zague a partir do canto inferior direito, pulando a coluna 6.
  const bitsDados = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bitsDados.push((cw >>> i) & 1);
  }
  for (let i = 0; i < RESTO[versao]; i++) bitsDados.push(0);

  let idx = 0;
  let subindo = true;
  for (let col = tam - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let passo = 0; passo < tam; passo++) {
      const r = subindo ? tam - 1 - passo : passo;
      for (const c of [col, col - 1]) {
        if (m[r][c] === null) {
          let v = idx < bitsDados.length ? bitsDados[idx++] === 1 : false;
          if (MASCARAS[mascara](r, c)) v = !v;
          m[r][c] = v;
        }
      }
    }
    subindo = !subindo;
  }

  // Format info nas duas posicoes (bit 14 = mais significativo primeiro).
  const fmt = bitsFormato(mascara);
  const bit = (i) => ((fmt >>> i) & 1) === 1; // i = 0..14, 14 = MSB
  // Copia 1: ao redor do localizador superior esquerdo.
  for (let i = 0; i <= 5; i++) m[8][i] = bit(14 - i);
  m[8][7] = bit(8);
  m[8][8] = bit(7);
  m[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) m[5 - i][8] = bit(5 - i);
  // Copia 2: dividida entre os outros dois cantos.
  for (let i = 0; i < 7; i++) m[tam - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) m[8][tam - 8 + i] = bit(7 - i);
  m[tam - 8][8] = true; // modulo escuro (sobrepoe a posicao reservada)

  return m;
}

/* ---------------- Avaliacao de penalidade (regras 1-4) ---------------- */

function penalidade(m) {
  const tam = m.length;
  let total = 0;

  // Regra 1: sequencias de 5+ modulos iguais em linha/coluna.
  const regra1 = (linha) => {
    let soma = 0, cor = linha[0], seq = 1;
    for (let i = 1; i <= linha.length; i++) {
      if (i < linha.length && linha[i] === cor) seq++;
      else {
        if (seq >= 5) soma += 3 + (seq - 5);
        cor = linha[i]; seq = 1;
      }
    }
    return soma;
  };
  for (let r = 0; r < tam; r++) {
    total += regra1(m[r]);
    total += regra1(m.map((linha) => linha[r]));
  }

  // Regra 2: blocos 2x2 da mesma cor.
  for (let r = 0; r < tam - 1; r++) {
    for (let c = 0; c < tam - 1; c++) {
      if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) {
        total += 3;
      }
    }
  }

  // Regra 3: padrao 1011101 com 4 modulos brancos antes ou depois.
  const padrao = [true, false, true, true, true, false, true];
  const regra3 = (linha) => {
    let soma = 0;
    for (let i = 0; i + 7 <= linha.length; i++) {
      if (!padrao.every((v, j) => linha[i + j] === v)) continue;
      const antes = i >= 4 && linha.slice(i - 4, i).every((v) => !v);
      const depois = i + 11 <= linha.length && linha.slice(i + 7, i + 11).every((v) => !v);
      if (antes || depois) soma += 40;
    }
    return soma;
  };
  for (let r = 0; r < tam; r++) {
    total += regra3(m[r]);
    total += regra3(m.map((linha) => linha[r]));
  }

  // Regra 4: proporcao de modulos pretos afastada de 50% (passos de 5%).
  const pretos = m.flat().filter(Boolean).length;
  const percent = (pretos * 100) / (tam * tam);
  total += Math.floor(Math.abs(percent - 50) / 5) * 10;

  return total;
}

/* ---------------- API publica ---------------- */

/**
 * Matriz de booleanos do QR (true = modulo preto), sem quiet zone.
 * @param {string} texto Texto a codificar (UTF-8, modo byte, nivel M).
 * @returns {boolean[][]}
 */
function qrMatriz(texto) {
  const bytes = Array.from(new TextEncoder().encode(String(texto)));
  const versao = escolherVersao(bytes.length);
  const codewords = codewordsFinais(bytes, versao);
  let melhor = null;
  let menorPenalidade = Infinity;
  for (let mascara = 0; mascara < 8; mascara++) {
    const m = montar(versao, codewords, mascara);
    const p = penalidade(m);
    if (p < menorPenalidade) {
      menorPenalidade = p;
      melhor = m;
    }
  }
  return melhor;
}

/**
 * SVG do QR: modulos pretos sobre fundo branco, quiet zone de 4 modulos.
 * @param {string} texto Texto a codificar.
 * @param {{tamanho?: number}} [opcoes] tamanho = lado do SVG em px (padrao 256).
 * @returns {string} String SVG.
 */
function qrSvg(texto, opcoes) {
  const tamanho = (opcoes && opcoes.tamanho) || 256;
  const m = qrMatriz(texto);
  const tam = m.length;
  const total = tam + 8; // quiet zone de 4 modulos de cada lado
  let caminho = '';
  for (let r = 0; r < tam; r++) {
    for (let c = 0; c < tam; c++) {
      if (m[r][c]) caminho += 'M' + (c + 4) + ' ' + (r + 4) + 'h1v1h-1z';
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + tamanho + '" height="' + tamanho +
    '" viewBox="0 0 ' + total + ' ' + total + '" shape-rendering="crispEdges">' +
    '<rect width="' + total + '" height="' + total + '" fill="#ffffff"/>' +
    '<path d="' + caminho + '" fill="#000000"/></svg>';
}

/* ---------- página pública do app (/app) ----------
   É o link de instalação que o Alex compartilha: player web com o
   layout/cores/logo que ele escolheu no painel, botão do APK Android,
   instrução pro iPhone e QR. Sem login: é pros ouvintes. */
function escHtml(t) {
  return String(t === undefined || t === null ? "" : t)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const ESTILO_LAYOUT = {
  classico: { fundo: "linear-gradient(180deg,#2a1450,#12082e)", texto: "#fff", suave: "#cfc4ee", cartao: "#ffffff14", borda: "#ffffff2a" },
  escuro: { fundo: "#050505", texto: "#fff", suave: "#9a9a9a", cartao: "#141414", borda: "#2a2a2a" },
  claro: { fundo: "linear-gradient(180deg,#ffffff,#eef0f7)", texto: "#141a2e", suave: "#5a6274", cartao: "#ffffff", borda: "#e3e7ef" },
  dourado: { fundo: "linear-gradient(180deg,#1a1206,#000)", texto: "#fff7e0", suave: "#d9c48a", cartao: "#ffffff10", borda: "#f5b30144" },
  verde: { fundo: "linear-gradient(180deg,#06351f,#02180d)", texto: "#eafff2", suave: "#a8d8bc", cartao: "#ffffff12", borda: "#ffffff26" },
  minimalista: { fundo: "#ffffff", texto: "#111", suave: "#666", cartao: "#ffffff", borda: "#e5e5e5" }
};
function paginaApp(req) {
  const app = lerApp();
  const st = ESTILO_LAYOUT[app.layout] || ESTILO_LAYOUT.classico;
  const logo = app.logoUrl || "/logo.png";
  const link = origemDoPedido(req) + "/app";
  const zap = app.whatsapp
    ? '<a class="btn zap" href="https://wa.me/' + escHtml(app.whatsapp) + '" target="_blank" rel="noopener">💬 Pedir música no WhatsApp</a>'
    : "";
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escHtml(app.nome)} — ouça a rádio</title>
<meta name="description" content="${escHtml(app.descricao || app.slogan)}">
<meta property="og:title" content="${escHtml(app.nome)}">
<meta property="og:description" content="${escHtml(app.slogan)}">
<meta property="og:image" content="${escHtml(logo)}">
<link rel="manifest" href="/app/manifest.json">
<meta name="theme-color" content="${escHtml(app.cor)}">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:${st.fundo};color:${st.texto};min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:34px 18px 40px;text-align:center}
.logo{width:170px;height:170px;border-radius:50%;object-fit:cover;border:5px solid ${escHtml(app.cor2)};box-shadow:0 14px 40px #0006;background:#fff}
h1{font-size:34px;margin:22px 0 6px;letter-spacing:-.5px}
.slogan{color:${st.suave};font-size:17px;max-width:480px;line-height:1.45}
.desc{color:${st.suave};max-width:480px;line-height:1.55;margin-top:12px}
.player{margin:30px 0 8px;display:flex;flex-direction:column;align-items:center;gap:14px}
.play{width:104px;height:104px;border-radius:50%;border:none;cursor:pointer;background:${escHtml(app.cor)};color:#fff;font-size:42px;box-shadow:0 12px 34px #0007}
.play:active{transform:scale(.97)}
.agora{font-weight:700;min-height:24px}
.agora small{display:block;color:${st.suave};font-weight:500;margin-top:3px}
.btn{display:block;width:min(420px,92vw);padding:17px;border-radius:16px;font-weight:800;font-size:17px;text-decoration:none;margin-top:14px;background:${escHtml(app.cor2)};color:#1a1206}
.btn.zap{background:#25d366;color:#06351f}
.cartao{width:min(460px,94vw);background:${st.cartao};border:1px solid ${st.borda};border-radius:20px;padding:20px;margin-top:26px;text-align:left;line-height:1.6}
.cartao h2{font-size:19px;margin-bottom:8px}
.cartao p{color:${st.suave}}
.qr{width:190px;height:190px;background:#fff;border-radius:16px;padding:10px;margin:22px auto 6px;display:block}
.rodape{margin-top:34px;color:${st.suave};font-size:13px}
.rodape a{color:inherit}
</style>
</head>
<body>
<img class="logo" src="${escHtml(logo)}" alt="${escHtml(app.nome)}">
<h1>${escHtml(app.nome)}</h1>
<p class="slogan">${escHtml(app.slogan)}</p>
${app.descricao ? '<p class="desc">' + escHtml(app.descricao) + "</p>" : ""}
<div class="player">
  <button class="play" id="btnPlay" aria-label="Ouvir a rádio">▶</button>
  <div class="agora"><span id="agoraTitulo">Toque no play para ouvir</span><small id="agoraArtista">ao vivo, sertanejo o dia todo</small></div>
</div>
<a class="btn" href="/Radiooliveira2015.apk">📲 ${escHtml(app.textoBotao)} (Android)</a>
${zap}
<div class="cartao">
  <h2>Como instalar</h2>
  <p><b>Android:</b> toque no botão acima, baixe o arquivo e abra para instalar. Se o celular perguntar, permita instalar desta fonte.</p>
  <p style="margin-top:10px"><b>iPhone:</b> toque em Compartilhar no Safari e depois em “Adicionar à Tela de Início”. A rádio fica como um aplicativo, sem baixar nada.</p>
</div>
<img class="qr" src="/app/qr.svg" alt="QR Code desta página">
<p class="slogan">Aponte a câmera do celular para abrir esta página</p>
<p class="rodape">© 2026 ${escHtml(app.nome)} · <a href="/">radiooliveira2015.com.br</a></p>
<audio id="audio" preload="none"></audio>
<script>
var audio=document.getElementById("audio"),btn=document.getElementById("btnPlay");
btn.onclick=function(){
  if(audio.paused){
    if(!audio.src)audio.src=${JSON.stringify(STREAM_URL)};
    audio.play().then(function(){btn.textContent="⏸";}).catch(function(){alert("Não consegui tocar agora. Confira a internet e tente de novo.");});
  }else{audio.pause();audio.removeAttribute("src");audio.load();btn.textContent="▶";}
};
function agora(){
  fetch("/painel/api/agora",{cache:"no-store"}).then(function(r){return r.json();}).then(function(d){
    var np=d&&d.now_playing&&d.now_playing.song;
    if(np&&np.title){
      document.getElementById("agoraTitulo").textContent=np.title;
      document.getElementById("agoraArtista").textContent=np.artist||"";
    }
  }).catch(function(){});
}
agora();setInterval(agora,30000);
</script>
</body>
</html>`;
}
async function tratarApp(req, res, url) {
  const p = url.pathname;
  if (req.method !== "GET") return false;
  try {
    if (p === "/app" || p === "/app/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(paginaApp(req));
      return true;
    }
    if (p === "/app/logo") {
      for (const ext of ["png", "jpg", "webp"]) {
        const arquivo = path.join(DATA_DIR, "app-logo." + ext);
        if (fs.existsSync(arquivo)) {
          res.writeHead(200, {
            "Content-Type": ext === "jpg" ? "image/jpeg" : "image/" + ext,
            "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"
          });
          fs.createReadStream(arquivo).pipe(res);
          return true;
        }
      }
      const padrao = path.join(__dirname, "public", "logo.png");
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
      fs.createReadStream(padrao).pipe(res);
      return true;
    }
    if (p === "/app/qr.svg") {
      const svg = qrSvg(origemDoPedido(req) + "/app");
      const cab = { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-cache" };
      if (url.searchParams.get("baixar")) cab["Content-Disposition"] = 'attachment; filename="qr-radiooliveira2015.svg"';
      res.writeHead(200, cab);
      res.end(svg);
      return true;
    }
    if (p === "/app/manifest.json") {
      const app = lerApp();
      return json(res, 200, {
        name: app.nome, short_name: app.nome.slice(0, 24),
        description: app.descricao || app.slogan,
        start_url: "/app", scope: "/app", display: "standalone",
        background_color: app.cor, theme_color: app.cor,
        icons: [{ src: app.logoUrl || "/logo.png", sizes: "512x512", type: "image/png", purpose: "any" }]
      });
    }
    /* Players e widgets embutíveis (código de integração do painel) */
    if (p === "/app/player" || p === "/app/widget/tocando" || p === "/app/widget/ouvintes") {
      const app = lerApp();
      const modelo = ["classico", "escuro", "claro"].includes(url.searchParams.get("modelo"))
        ? url.searchParams.get("modelo") : "classico";
      const fundo = modelo === "claro" ? "#ffffff" : modelo === "escuro" ? "#0a0a0a" : app.cor;
      const texto = modelo === "claro" ? "#141a2e" : "#ffffff";
      const logo = app.logoUrl || "/logo.png";
      let corpo = "";
      if (p === "/app/player") {
        corpo = '<img src="' + escHtml(logo) + '" alt="" style="width:64px;height:64px;border-radius:50%;object-fit:cover">' +
          '<div style="flex:1;min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escHtml(app.nome) + '</b>' +
          '<span id="t" style="opacity:.85;font-size:14px">Toque no play para ouvir</span></div>' +
          '<button id="b" aria-label="Ouvir" style="width:64px;height:64px;border-radius:50%;border:none;background:' + escHtml(app.cor2) + ';color:#1a1206;font-size:26px;cursor:pointer">▶</button>' +
          '<audio id="a" preload="none"></audio><script>' +
          'var a=document.getElementById("a"),b=document.getElementById("b");' +
          'b.onclick=function(){if(a.paused){if(!a.src)a.src=' + JSON.stringify(STREAM_URL) + ';a.play().then(function(){b.textContent="⏸";});}else{a.pause();a.removeAttribute("src");a.load();b.textContent="▶";}};' +
          'function ag(){fetch("/painel/api/agora").then(function(r){return r.json();}).then(function(d){var np=d.now_playing&&d.now_playing.song;if(np&&np.title)document.getElementById("t").textContent=(np.artist?np.artist+" – ":"")+np.title;}).catch(function(){});}ag();setInterval(ag,30000);' +
          '</' + 'script>';
      } else if (p === "/app/widget/tocando") {
        corpo = '<span style="font-size:22px">🎵</span><div style="flex:1;min-width:0">' +
          '<b style="display:block;font-size:13px;letter-spacing:.5px;opacity:.8">TOCANDO AGORA</b>' +
          '<span id="t" style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Carregando…</span></div>' +
          '<script>function ag(){fetch("/painel/api/agora").then(function(r){return r.json();}).then(function(d){var np=d.now_playing&&d.now_playing.song;document.getElementById("t").textContent=np&&np.title?((np.artist?np.artist+" – ":"")+np.title):"Radiooliveira2015 ao vivo";}).catch(function(){});}ag();setInterval(ag,30000);</' + 'script>';
      } else {
        corpo = '<span style="font-size:22px">👥</span><div style="flex:1;min-width:0">' +
          '<b id="n" style="font-size:26px">—</b> <span style="opacity:.85">ouvintes agora</span></div>' +
          '<script>function ag(){fetch("/painel/api/agora").then(function(r){return r.json();}).then(function(d){document.getElementById("n").textContent=(d.listeners&&d.listeners.current)||0;}).catch(function(){});}ag();setInterval(ag,30000);</' + 'script>';
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escHtml(app.nome) + '</title></head>' +
        '<body style="margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:' + fundo + ';color:' + texto + '">' +
        '<div style="display:flex;align-items:center;gap:14px;padding:14px 16px;min-height:64px">' + corpo + '</div></body></html>');
      return true;
    }
    return false;
  } catch (err) {
    json(res, 500, { erro: "Erro ao abrir a página do app." });
    return true;
  }
}

/* ---------- arquivos do painel + entrada do módulo ---------- */
const ESTATICOS = {
  "/painel/": ["index.html", "text/html; charset=utf-8"],
  "/painel/index.html": ["index.html", "text/html; charset=utf-8"],
  "/painel/logo-ro2015.webp": ["logo-ro2015.webp", "image/webp"],
  "/painel/logo.png": ["logo.png", "image/png"]
};

/* Chamado pelo server.js do site só para /painel e /painel/*.
   Devolve true se tratou a requisição. */
async function tratar(req, res, url) {
  const p = url.pathname;
  if (p === "/painel") {
    res.writeHead(302, { Location: "/painel/", "Cache-Control": "no-store" });
    res.end();
    return true;
  }
  if (!p.startsWith("/painel/")) return false;
  try {
    if (p.startsWith("/painel/api/")) { await api(req, res, url); return true; }
    const est = ESTATICOS[p];
    if (est && req.method === "GET") {
      const arquivo = path.join(__dirname, "painel", est[0]);
      if (fs.existsSync(arquivo)) {
        res.writeHead(200, {
          "Content-Type": est[1],
          "Cache-Control": est[0].endsWith(".html") ? "no-cache" : "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "X-Robots-Tag": "noindex, nofollow"
        });
        fs.createReadStream(arquivo).pipe(res);
        return true;
      }
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Não encontrado.");
    return true;
  } catch (err) {
    json(res, 500, { erro: "Erro no servidor do painel." });
    return true;
  }
}

module.exports = { tratar, tratarApp, sessaoValida };
