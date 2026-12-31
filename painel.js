"use strict";
/* Painel RO2015 STREAMING — módulo dentro do site (radiooliveira2015.com.br/painel).
   Serve o painel, guarda o login do Alex (hash em DATA_DIR/painel.json,
   separado da Área do Alex) e faz proxy autenticado para a API do
   servidor da rádio. A chave da API NUNCA fica no código nem no navegador: ela
   vem só da variável de ambiente AZURACAST_API_KEY. O código de
   segurança do primeiro acesso/recuperação vem de PAINEL_CODIGO.
   Sem link público no site: só o Alex entra, igual à Área. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const net = require("net");
const tls = require("tls");
const dns = require("dns");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PAINEL_CODIGO = process.env.PAINEL_CODIGO || "";
const AZURA_URL = (process.env.AZURACAST_URL || "https://perch-26293.masterdaweb.net").replace(/\/$/, "");
const AZURA_KEY = process.env.AZURACAST_API_KEY || "";
const STATION_ID = process.env.AZURACAST_STATION_ID || "1";
const SHORT_NAME = process.env.AZURACAST_SHORT_NAME || "radiooliveira2015_";
const DB_FILE = path.join(DATA_DIR, "painel.json");
const APP_FILE = path.join(DATA_DIR, "app.json");
const LOG_FILE = path.join(DATA_DIR, "painel-log.json");
const STREAMING_FILE = path.join(DATA_DIR, "streaming.json");
const SESSOES_FILE = path.join(DATA_DIR, "painel-sessoes.json");
const API_FILE = path.join(DATA_DIR, "painel-api.json");
const AVISOS_FILE = path.join(DATA_DIR, "painel-avisos.json");
const SITE_HOME_FILE = path.join(DATA_DIR, "site-home.json");
const MAX_UPLOAD = 60 * 1024 * 1024; // 60 MB por música
const STREAM_URL = AZURA_URL + "/listen/" + SHORT_NAME + "/radio.mp3";
let cacheBuscaBiblioteca = { quando: 0, itens: [] };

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
  anuncio: { ligado: false, texto: "", link: "" },
  menus: [
    { id: "pedidos", nome: "🎵 Pedir música", link: "/app/widget/pedidos", ordem: 1, mostrar: true },
    { id: "grade", nome: "🗓 Grade de programação", link: "/app/widget/grade", ordem: 2, mostrar: true },
    { id: "chat", nome: "💬 Chat com a rádio", link: "/app/widget/chat", ordem: 3, mostrar: true },
    { id: "site", nome: "🌐 Site da rádio", link: "/", ordem: 4, mostrar: true }
  ],
  pushCampanhas: [],
  atualizadoEm: null
};
function linkSeguroApp(v) {
  const t = textoLimpo(v, 500);
  if (!t) return "";
  if (/^\/(?!\/)/.test(t)) return t;
  const u = urlPublicaSegura(t);
  return u ? u.toString() : null;
}
function normalizarMenusApp(lista) {
  if (!Array.isArray(lista)) return null;
  const menus = [];
  for (const m of lista.slice(0, 12)) {
    if (!m || typeof m !== "object") continue;
    const nome = textoLimpo(m.nome, 40);
    const link = linkSeguroApp(m.link);
    if (!nome || link === null || !link) continue;
    menus.push({ id: textoLimpo(m.id, 40) || novoId(), nome, link,
      ordem: Math.min(99, Math.max(0, Number(m.ordem) || 0)), mostrar: m.mostrar !== false });
  }
  return menus.sort((a, b) => a.ordem - b.ordem);
}
function normalizarAnuncioApp(a) {
  if (!a || typeof a !== "object") return { ligado: false, texto: "", link: "" };
  const link = linkSeguroApp(a.link);
  return { ligado: a.ligado === true, texto: textoLimpo(a.texto, 160), link: link || "" };
}
function lerApp() {
  try {
    const lido = JSON.parse(fs.readFileSync(APP_FILE, "utf8"));
    const app = Object.assign({}, APP_PADRAO, lido);
    if (!LAYOUTS_APP.some(l => l.id === app.layout)) app.layout = "classico";
    app.anuncio = normalizarAnuncioApp(lido.anuncio);
    const menus = normalizarMenusApp(lido.menus);
    app.menus = menus && menus.length ? menus
      : JSON.parse(JSON.stringify(APP_PADRAO.menus));
    app.pushCampanhas = Array.isArray(lido.pushCampanhas)
      ? lido.pushCampanhas.filter(x => x && typeof x === "object").slice(0, 50) : [];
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


/* ---------- Geo-Blocking e Proteção ----------
   A regra que o Alex escolhe fica em DATA_DIR/streaming.json. A aplicação
   real é no perfil da estação no servidor: frontend_config.banned_countries
   (países bloqueados), banned_ips/banned_user_agents e enable_streamers.
   No modo "só estes países ouvem", banned_countries recebe todos os códigos
   ISO menos os escolhidos. Se a API recusar, salvamos a escolha e avisamos
   que ainda não foi aplicada — nunca fingimos bloqueio. */
const CODIGOS_ISO = ("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW").split(" ");
const ISO_SET = new Set(CODIGOS_ISO);
const STREAMING_PADRAO = {
  geo: { ativo: false, modo: "permitidos", paises: [], aplicado: false, precisaReiniciar: false, erroAplicacao: null, atualizadoEm: null },
  protecao: { locutoresAoVivo: true, pedidosMusica: false, ipsBloqueados: "", navegadoresBloqueados: "", aplicado: false, precisaReiniciar: false, erroAplicacao: null, atualizadoEm: null },
  flood: { ativo: false, aplicado: false, erroAplicacao: null, atualizadoEm: null },
  sala: { codigo: "", sessoes: 0, entradas: 0, limite: 10, eventos: [] },
  configRadio: { email: "radiooliveira2014@gmail.com", hls: false, hlsAplicado: false, monitoramento: true, atualizadoEm: null },
  relay: { ativo: false, monitorar: false, ip: "", porta: "", mount: "", url: "", aplicado: false, erroAplicacao: null, atualizadoEm: null },
  trocaPlaylist: null,
  disparos: [],
  spots: [],
  projetos: [],
  preferencias: { telaInicial: "inicio", mostrarAtalho: true, idioma: "pt-BR", fuso: "America/Sao_Paulo",
    notificacoes: { pedidos: true, recados: true },
    personalizacao: { tema: "claro", compacto: false } },
  player: { modelo: "classico", cor: "#5b2a86", popup: false, responsivo: true, autoplay: false, redes: true, posicao: "rodape" },
  widgets: { cor: "#5b2a86", mostrar: { chat: true, pedidos: true, top: true, historico: true, grade: true, recados: true } },
  reacoes: {},
  restricoes: [],
  autodj: { canal: "estereo", formato: "mp3", bitrate: 128, taxa: 48000, protecoes: true, aoVivo: true },
  horaCertaVoz: { escolhida: "voz-homem1", aplicada: "atual", atualizadoEm: "2026-12-17T14:30:04.000Z" },
  horaMinutos: { ligado: false, frequencia: 5, playlistPronta: false, ultimoDisparo: null, ultimoErro: null, atualizadoEm: null },
  chat: [],
  campanhas: [],
  blocosComerciais: [],
  opcoesIntervalo: { vinhetaEntrada: true, comerciais: true, vinhetaSaida: true },
  recadosAprovados: [],
  embaralhamento: { ultimoDia: null, ultimoEm: null, playlists: [], falhas: [] },
  transicao: { semMontar: true, aplicado: false, antes: null, depois: null,
    precisaReiniciar: false, reiniciado: false, erro: null, atualizadoEm: null }
};
function lerStreaming() {
  try {
    const lido = JSON.parse(fs.readFileSync(STREAMING_FILE, "utf8"));
    const base = JSON.parse(JSON.stringify(STREAMING_PADRAO));
    const dados = Object.assign(base, lido);
    for (const k of ["geo", "protecao", "flood", "sala", "configRadio", "relay", "preferencias", "player", "widgets", "autodj", "opcoesIntervalo", "horaMinutos", "embaralhamento", "transicao"])
      dados[k] = Object.assign({}, STREAMING_PADRAO[k], lido[k] || {});
    dados.preferencias.notificacoes = Object.assign({}, STREAMING_PADRAO.preferencias.notificacoes,
      (lido.preferencias && lido.preferencias.notificacoes) || {});
    dados.preferencias.personalizacao = Object.assign({}, STREAMING_PADRAO.preferencias.personalizacao,
      (lido.preferencias && lido.preferencias.personalizacao) || {});
    dados.horaCertaVoz = Object.assign({}, STREAMING_PADRAO.horaCertaVoz,
      typeof lido.horaCertaVoz === "string" ? { escolhida: lido.horaCertaVoz, aplicada: lido.horaCertaVoz }
        : (lido.horaCertaVoz || {}));
    for (const k of ["disparos", "spots", "projetos", "restricoes", "chat", "campanhas", "blocosComerciais", "recadosAprovados"])
      if (!Array.isArray(dados[k])) dados[k] = [];
    if (!dados.reacoes || typeof dados.reacoes !== "object") dados.reacoes = {};
    return dados;
  } catch { return JSON.parse(JSON.stringify(STREAMING_PADRAO)); }
}
/* Proteção contra flood/robôs: lista de programas conhecidos por copiar
   rádio e abrir conexões em massa. Ligar = gravar essa lista nos
   navegadores bloqueados do servidor; desligar = tirar só ela, sem
   apagar bloqueios que o Alex escreveu na mão. */
const FLOOD_UAS = ["StreamRipper", "HTTrack", "AhrefsBot", "SemrushBot", "MJ12bot", "DotBot", "BLEXBot", "DataForSeoBot"];
function semFlood(texto) {
  return String(texto || "").split(/\r?\n/).map(x => x.trim()).filter(x => x && !FLOOD_UAS.includes(x)).join("\n");
}
function comFlood(texto, ativo) {
  const linhas = semFlood(texto).split("\n").filter(Boolean);
  if (ativo) linhas.push(...FLOOD_UAS);
  return [...new Set(linhas)].join("\n");
}
function lerSiteDB() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "db.json"), "utf8")); }
  catch { return { pedidos: [], recados: [], top10: [] }; }
}
function novoId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function urlPublicaSegura(txt) {
  let u;
  try { u = new URL(String(txt || "")); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host === "::1") return null;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 169 && b === 254)) return null;
  }
  return u;
}
function salvarStreaming(dados) {
  const tmp = STREAMING_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(dados, null, 2));
  fs.renameSync(tmp, STREAMING_FILE);
}
function paisesLimpos(v) {
  return [...new Set((Array.isArray(v) ? v : []).map(x => String(x || "").trim().toUpperCase()).filter(x => ISO_SET.has(x)))].sort();
}
function paisesBloqueadosDaRegra(geo) {
  if (!geo.ativo) return [];
  const escolhidos = new Set(paisesLimpos(geo.paises));
  return geo.modo === "bloqueados"
    ? [...escolhidos].sort()
    : CODIGOS_ISO.filter(c => !escolhidos.has(c));
}
function extrairEstacao(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (payload.station && typeof payload.station === "object") return payload.station;
  if (payload.data && typeof payload.data === "object" && (payload.data.frontend_config || payload.data.enable_streamers !== undefined)) return payload.data;
  return payload;
}
async function lerPerfilEstacao() {
  const tentativas = [S + "/profile/edit", "/api/admin/station/" + STATION_ID];
  let ultimoErro = null;
  for (const rota of tentativas) {
    try {
      const payload = await azura("GET", rota);
      const estacao = extrairEstacao(payload);
      if (estacao && (estacao.frontend_config !== undefined || estacao.enable_streamers !== undefined || estacao.name))
        return { rota, payload, estacao };
      ultimoErro = new Error("O servidor não devolveu o perfil editável da estação.");
    } catch (e) { ultimoErro = e; }
  }
  throw ultimoErro || new Error("Não consegui ler o perfil da estação.");
}
async function atualizarPerfilEstacao(mudar) {
  const atual = await lerPerfilEstacao();
  const payload = JSON.parse(JSON.stringify(atual.payload));
  const estacao = extrairEstacao(payload);
  if (!estacao.frontend_config || typeof estacao.frontend_config !== "object") estacao.frontend_config = {};
  mudar(estacao);
  await azura("PUT", atual.rota, payload);
  const conferido = await lerPerfilEstacao();
  return conferido;
}
function configFrontend(estacao) {
  return estacao && estacao.frontend_config && typeof estacao.frontend_config === "object"
    ? estacao.frontend_config : {};
}
function listasIguais(a, b) {
  const x = [...new Set((a || []).map(v => String(v).toUpperCase()))].sort();
  const y = [...new Set((b || []).map(v => String(v).toUpperCase()))].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
async function ouvintesPorPais() {
  try {
    const lista = await azura("GET", S + "/listeners");
    const ouvintes = Array.isArray(lista) ? lista : [];
    const mapa = new Map();
    let identificados = 0;
    for (const o of ouvintes) {
      const loc = o && o.location && typeof o.location === "object" ? o.location : {};
      const pais = textoLimpo(loc.country || loc.country_name || loc.country_code || "", 80);
      if (!pais || (loc.status && loc.status !== "success")) continue;
      identificados++;
      mapa.set(pais, (mapa.get(pais) || 0) + 1);
    }
    return {
      total: ouvintes.length,
      identificados,
      paises: [...mapa.entries()].map(([pais, qtd]) => ({ pais, qtd })).sort((a, b) => b.qtd - a.qtd || a.pais.localeCompare(b.pais, "pt-BR")),
      erro: null
    };
  } catch (e) {
    return { total: null, identificados: 0, paises: [], erro: e.message };
  }
}
async function estadoGeo() {
  const dados = lerStreaming();
  const geo = dados.geo;
  geo.paises = paisesLimpos(geo.paises);
  geo.modo = geo.modo === "bloqueados" ? "bloqueados" : "permitidos";
  geo.ativo = !!geo.ativo;
  const esperado = paisesBloqueadosDaRegra(geo);
  let aplicado = false, precisaReiniciar = !!geo.precisaReiniciar, erro = geo.erroAplicacao || null, bloqueadosNoServidor = null;
  try {
    const { estacao } = await lerPerfilEstacao();
    bloqueadosNoServidor = paisesLimpos(configFrontend(estacao).banned_countries);
    aplicado = listasIguais(bloqueadosNoServidor, esperado);
    precisaReiniciar = !!estacao.needs_restart;
    if (aplicado) erro = null;
    else if (!erro) erro = "A regra salva aqui ainda não é a que está no servidor. Toque em Salvar regra para aplicar.";
  } catch (e) {
    erro = e.message;
  }
  const ouvintes = await ouvintesPorPais();
  return { geo: Object.assign({}, geo, { aplicado, precisaReiniciar, erroAplicacao: erro }), bloqueadosNoServidor, ouvintes };
}
function linhasLimpas(v, maxLinhas, maxChars) {
  const texto = Array.isArray(v) ? v.join("\n") : String(v || "");
  return texto.split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(0, maxLinhas)
    .map(x => x.slice(0, maxChars)).join("\n");
}
function ipsValidos(texto) {
  if (!texto) return true;
  return texto.split("\n").every(linha =>
    /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(linha) ||
    /^[0-9a-fA-F:]+(\/\d{1,3})?$/.test(linha));
}
async function estadoProtecao() {
  const dados = lerStreaming();
  const salvo = dados.protecao;
  let servidor = null, erro = salvo.erroAplicacao || null;
  try {
    const { estacao } = await lerPerfilEstacao();
    const fc = configFrontend(estacao);
    servidor = {
      locutoresAoVivo: estacao.enable_streamers !== false,
      pedidosMusica: !!estacao.enable_requests,
      ipsBloqueados: String(fc.banned_ips || ""),
      navegadoresBloqueados: semFlood(fc.banned_user_agents || ""),
      precisaReiniciar: !!estacao.needs_restart
    };
    erro = null;
  } catch (e) { erro = e.message; }
  let locutores = null;
  try {
    const lista = await azura("GET", S + "/streamers");
    locutores = Array.isArray(lista) ? lista.length : null;
  } catch {}
  const ouvintes = await ouvintesPorPais();
  const atual = servidor || {
    locutoresAoVivo: salvo.locutoresAoVivo !== false,
    pedidosMusica: !!salvo.pedidosMusica,
    ipsBloqueados: salvo.ipsBloqueados || "",
    navegadoresBloqueados: salvo.navegadoresBloqueados || "",
    precisaReiniciar: !!salvo.precisaReiniciar
  };
  return {
    protecao: Object.assign({}, atual, {
      aplicado: !!servidor,
      erroAplicacao: erro,
      atualizadoEm: salvo.atualizadoEm || null
    }),
    flood: dados.flood,
    locutoresCadastrados: locutores,
    ouvintesAgora: ouvintes.total,
    geo: dados.geo
  };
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

/* ---------- Aparelhos conectados (sessões do painel) ----------
   A validade continua em db.sessoes (hash do cookie, em painel.json).
   O registro de aparelhos fica em DATA_DIR/painel-sessoes.json, ligado
   pelo mesmo hash (o hash nunca sai para a tela; cada sessão tem um id
   público próprio). Sessão antiga, de antes deste registro, NÃO é
   expulsa: na primeira vez que ela aparece, ganha registro na hora
   (migração suave), com primeiro acesso = quando ela foi criada.
   Encerrar um aparelho apaga a sessão de verdade: o cookie dele passa
   a receber 401 na próxima chamada. */
function lerRegistroSessoes() {
  try {
    const d = JSON.parse(fs.readFileSync(SESSOES_FILE, "utf8"));
    if (d && typeof d === "object" && d.sessoes && typeof d.sessoes === "object") return d;
  } catch {}
  return { sessoes: {} };
}
function salvarRegistroSessoes(reg) {
  try {
    const tmp = SESSOES_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2));
    fs.renameSync(tmp, SESSOES_FILE);
  } catch {}
}
function descreverAparelho(ua) {
  const u = String(ua || "");
  let aparelho = "Computador";
  if (/iPhone/i.test(u)) aparelho = "iPhone";
  else if (/iPad/i.test(u)) aparelho = "iPad";
  else if (/Android/i.test(u)) aparelho = /Mobile/i.test(u) ? "Celular Android" : "Tablet Android";
  else if (/Windows/i.test(u)) aparelho = "Computador Windows";
  else if (/Macintosh|Mac OS/i.test(u)) aparelho = "Computador Mac";
  else if (/Linux/i.test(u)) aparelho = "Computador Linux";
  let navegador = "Navegador";
  if (/Edg\//i.test(u)) navegador = "Edge";
  else if (/OPR\/|Opera/i.test(u)) navegador = "Opera";
  else if (/SamsungBrowser/i.test(u)) navegador = "Samsung Internet";
  else if (/CriOS|Chrome\//i.test(u)) navegador = "Chrome";
  else if (/FxiOS|Firefox\//i.test(u)) navegador = "Firefox";
  else if (/Safari\//i.test(u)) navegador = "Safari";
  return { aparelho, navegador };
}
function ipMascarado(req) {
  let ip = String((req.headers && req.headers["x-forwarded-for"]) || "").split(",")[0].trim()
    || String((req.socket && req.socket.remoteAddress) || "");
  ip = ip.replace(/^::ffff:/i, "");
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.\d+$/);
  if (v4) return v4[1] + "." + v4[2] + "." + v4[3] + ".•••";
  if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":") + ":•••";
  return ip ? "•••" : "";
}
function registrarSessao(req, hash, criado) {
  const reg = lerRegistroSessoes();
  const agora = new Date().toISOString();
  const atual = reg.sessoes[hash];
  if (atual) {
    atual.ultimoAcesso = agora;
    if (!atual.ip) atual.ip = ipMascarado(req);
  } else {
    const d = descreverAparelho(req.headers && req.headers["user-agent"]);
    reg.sessoes[hash] = {
      id: crypto.randomBytes(9).toString("hex"),
      aparelho: d.aparelho, navegador: d.navegador, ip: ipMascarado(req),
      primeiroAcesso: new Date(criado || Date.now()).toISOString(),
      ultimoAcesso: agora
    };
  }
  salvarRegistroSessoes(reg);
  return reg.sessoes[hash];
}
function hashDaSessao(req) {
  const m = String((req.headers && req.headers.cookie) || "").match(/painel_sessao=([a-f0-9]{64})/);
  return m ? hashToken(m[1]) : null;
}
function apagarSessao(hash) {
  if (!hash) return false;
  const tinha = !!db.sessoes[hash];
  delete db.sessoes[hash];
  salvarDB(db);
  const reg = lerRegistroSessoes();
  if (reg.sessoes[hash]) { delete reg.sessoes[hash]; salvarRegistroSessoes(reg); }
  return tinha;
}
const SESSAO_LEMBRAR_MS = 180 * 24 * 3600 * 1000; /* caixinha marcada: entra direto por 180 dias */
const SESSAO_CURTA_MS = 12 * 3600 * 1000; /* sem marcar: só esta abertura do navegador, no máximo 12h */
function sessaoExpira(sessao) {
  if (!sessao) return 0;
  if (Number(sessao.expira) > 0) return Number(sessao.expira);
  return (Number(sessao.criado) || 0) + 30 * 24 * 3600 * 1000; /* sessões antigas: regra anterior */
}
function criarSessao(req, res, lembrar) {
  const token = novoToken();
  const agora = Date.now();
  const duracao = lembrar ? SESSAO_LEMBRAR_MS : SESSAO_CURTA_MS;
  /* A senha nunca é guardada no aparelho: só um token aleatório em cookie
     HttpOnly; no servidor fica apenas o hash dele, com a validade. */
  db.sessoes[hashToken(token)] = { criado: agora, expira: agora + duracao, lembrar: !!lembrar };
  salvarDB(db);
  registrarSessao(req, hashToken(token), agora);
  const https = process.env.NODE_ENV === "production" ||
    String(req.headers["x-forwarded-proto"] || "").includes("https");
  res.setHeader("Set-Cookie",
    "painel_sessao=" + token + "; HttpOnly; Path=/painel; SameSite=Lax" +
    (lembrar ? "; Max-Age=" + Math.floor(duracao / 1000) : "") +
    (https ? "; Secure" : ""));
}
function sessaoValida(req) {
  const hash = hashDaSessao(req);
  if (!hash) return false;
  const s = db.sessoes[hash];
  if (!(s && Date.now() < sessaoExpira(s))) return false;
  /* Migração suave + último acesso: registra/atualiza no máximo a cada
     5 minutos para não gravar arquivo a cada chamada. Nunca expulsa
     sessão antiga só por faltar registro. */
  try {
    const reg = lerRegistroSessoes();
    const atual = reg.sessoes[hash];
    if (!atual || Date.now() - Date.parse(atual.ultimoAcesso || 0) > 5 * 60 * 1000)
      registrarSessao(req, hash, s.criado);
  } catch {}
  return true;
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

/* ---------- proxy do servidor da rádio ---------- */
async function azura(metodo, rota, corpo) {
  if (!AZURA_KEY) {
    const e = new Error("A chave de ligação com o servidor ainda não foi colocada. Cole a chave AZURACAST_API_KEY no Railway para ativar esta função.");
    e.status = 503; throw e;
  }
  let r;
  try {
    r = await fetch(AZURA_URL + rota, {
      method: metodo,
      headers: { "X-API-Key": AZURA_KEY, "Content-Type": "application/json", "Accept": "application/json",
        /* Sem isto o servidor trata o pedido como robô de busca e recusa
           ("Search engine crawlers are not permitted" — visto em 17/12/2026). */
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 RO2015-Streaming" },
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
/* Operação em lote por caminho (apagar/mover/playlist de arquivo sem id,
   ex.: não processado, duração —): o servidor aceita PUT
   /files/batch com { do, files, ... }. NÃO é POST /batch/media — esse
   caminho não existe e o servidor responde "Method not allowed. Must
   be OPTIONS" (erro visto em produção ao apagar as 4 músicas restantes
   da pasta Sertanejo batidao em 22/12/2026). */
async function azuraLoteArquivos(lote) {
  return azura("PUT", S + "/files/batch", lote);
}
/* Colocar um arquivo na fila do AutoDJ: o servidor NÃO aceita POST /queue
   (só GET/OPTIONS — erro que o Alex viu em 17/12/2026). O caminho certo
   é o pedido: POST /request/{unique_id do arquivo}. */
let pedidosSemEspera = false;
function pedidosConferem(estacao) {
  const bc = estacao && estacao.backend_config && typeof estacao.backend_config === "object"
    ? estacao.backend_config : {};
  return !!(estacao && estacao.enable_requests &&
    Number(estacao.request_delay) === 0 &&
    Number(estacao.request_threshold) === 0 &&
    Number(bc.autodj_queue_length || 3) === 3);
}
async function garantirPedidosSemEspera() {
  /* Pedido no servidor espera de 5 a 10 minutos por padrão (request_delay)
     — a hora certa falaria o minuto errado (em 17/12/2026 ela falou
     "14h57" às 15h12). Zera a espera e a trava de repetição, uma vez por
     processo, e CONFERE relendo o perfil: se o servidor não gravou,
     avisa no log em vez de fingir que zerou. */
  if (pedidosSemEspera) return true;
  const { estacao } = await lerPerfilEstacao();
  if (pedidosConferem(estacao)) { pedidosSemEspera = true; return true; }
  const conferido = await atualizarPerfilEstacao(e => {
    e.enable_requests = true; e.request_delay = 0; e.request_threshold = 0;
    /* Fila de 3 músicas à frente (padrão do servidor): com 2, o
       AutoDJ ficava sem a próxima pronta e a música trancava entre
       uma e outra (21/12/2026). O pedido continua entrando na
       frente porque limpamos só o que está antes dele na fila. */
    if (!e.backend_config || typeof e.backend_config !== "object") e.backend_config = {};
    e.backend_config.autodj_queue_length = 3;
  });
  if (pedidosConferem(conferido && conferido.estacao)) {
    pedidosSemEspera = true; return true;
  }
  const atual = (conferido && conferido.estacao) || {};
  logPainel("Pedidos sem espera NÃO conferiram no servidor: enable_requests=" +
    atual.enable_requests + ", request_delay=" + atual.request_delay +
    ", request_threshold=" + atual.request_threshold + ".");
  return false;
}
/* O servidor recusa pedido por motivos diferentes, cada um com sua
   mensagem em inglês. Tratar todos como "erro" foi o que fez o Alex
   ver "a fila automática não respondeu" em 21/12/2026 ao pedir
   "Amado Batista - Amar Amar": a música mora numa playlist agendada
   da grade, que não estava liberada para pedidos, e a recusa
   ("cannot be requested") nem era reconhecida para tentar de novo. */
const RE_PEDIDO_JA_NA_FILA = /already requested|already.*pending|already enqueued/i;
const RE_PEDIDO_RECENTE = /too recently|submitted a request too recently/i;
const RE_PEDIDO_RECUSADO = /cannot be requested|not requestable|does not accept|accept requests|could not be found/i;
const ESPERA_PEDIDO_RECENTE_MS = Number(process.env.PEDIDO_ESPERA_MS) || 16000;
async function enfileirarMedia(media) {
  let unique = media && (media.uniqueId || media.unique_id);
  const id = media && (media.id || media.media_id);
  if (!unique && id) {
    const atual = await azura("GET", S + "/file/" + id);
    unique = atual && (atual.unique_id || (atual.media && atual.media.unique_id));
  }
  if (!unique) throw new Error("Não achei o código do arquivo no servidor para colocar na fila.");
  await garantirPedidosSemEspera().catch(e => {
    pedidosSemEspera = false;
    logPainel("Não consegui zerar a espera dos pedidos: " + e.message);
  });
  const pedir = () => azura("POST", S + "/request/" + encodeURIComponent(unique), {});
  try {
    return await pedir();
  } catch (e) {
    const msg = e.message || "";
    /* Já pedida e ainda na fila: não é erro, ela vai tocar. */
    if (RE_PEDIDO_JA_NA_FILA.test(msg)) return { jaNaFila: true, mensagem: msg };
    /* Pedido logo depois de outro (o anúncio entra segundos antes da
       música): o servidor pede uma espera curta. Espera e tenta de
       novo sozinho, sem o ouvinte precisar pedir outra vez. */
    if (RE_PEDIDO_RECENTE.test(msg)) {
      await new Promise(r => setTimeout(r, ESPERA_PEDIDO_RECENTE_MS));
      try { return await pedir(); }
      catch (e2) {
        if (RE_PEDIDO_JA_NA_FILA.test(e2.message || ""))
          return { jaNaFila: true, mensagem: e2.message };
        throw e2;
      }
    }
    /* Estação com pedidos desligados ou música fora de playlist
       liberada ("does not currently accept requests" / "cannot be
       requested"). Liga os pedidos no perfil e nas playlists —
       inclusive as agendadas da grade — e tenta uma vez de novo. */
    if (!RE_PEDIDO_RECUSADO.test(msg)) throw e;
    await garantirPedidosSemEspera().catch(() => {});
    /* Nada de atualizar TODAS as playlists aqui: eram dezenas de
       gravações no servidor de uma vez, pesando e fazendo a música
       trancar. Quem libera a playlist certa é o
       liberarMusicaParaPedido, só a da música pedida. */
    try { return await pedir(); }
    catch (e2) {
      if (RE_PEDIDO_JA_NA_FILA.test(e2.message || ""))
        return { jaNaFila: true, mensagem: e2.message };
      throw e2;
    }
  }
}


/* ---------- pedido automático do ouvinte (site e Telegram) ----------
   O ouvinte escreve cantor e música; procuramos na biblioteca do
   servidor próprio do Alex e colocamos na fila do AutoDJ pelo pedido
   do AzuraCast. A música atual termina inteira e a pedida toca em
   seguida, sem o Alex programar nada. Vinheta, hora certa, comercial,
   disparo e propaganda nunca entram como "música pedida". A busca
   casa palavra por palavra e exige o cantor pedido: título parecido
   de outro cantor nunca toca no lugar. Se a música certa não estiver
   na biblioteca, procuramos fora e importamos só áudio com licença
   de baixar/reusar (ver busca externa abaixo); não achando, o pedido
   fica anotado para o Alex e o ouvinte recebe esse aviso. */
const PALAVRAS_PEDIDO_IGNORAR = new Set(("a o as os um uma uns umas de da do das dos e em no na nos nas " +
  "por pelo pela para pra com sem que musica cantor cantora artista toca tocar coloca colocar " +
  "quero ouvir pedir pedido pede por favor radio ao vivo oficial clipe video audio").split(" "));
function normalizarPedido(v) {
  return String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " e ").replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ").trim();
}
function tokensPedido(v) {
  return [...new Set(normalizarPedido(v).split(" ")
    .filter(t => t.length >= 2 && !PALAVRAS_PEDIDO_IGNORAR.has(t)))];
}
function distanciaPedido(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1,
      d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
function ehInsercaoPedido(item) {
  const texto = normalizarPedido([item.caminho, item.nome, item.titulo, item.artista].join(" "));
  return /(^| )(hora certa|vinheta|vinhetas|comercial|comerciais|disparo|disparos|spot|spots|jingle|jingles|propaganda|propagandas)( |$)/.test(texto) ||
    /(hora-certa|disparos-texto|vinhetas-homem1|vinhetas-longas)/i.test(String(item.caminho || ""));
}
function rotuloMusicaPedido(item) {
  const titulo = String(item.titulo || "").trim();
  const artista = String(item.artista || "").trim();
  if (artista && titulo) return artista + " - " + titulo;
  if (titulo) return titulo;
  return String(item.nome || item.caminho || "Música").split("/").pop()
    .replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").trim();
}
function tokensSequenciaPedido(v) {
  return normalizarPedido(v).split(" ")
    .filter(t => t.length >= 2 && !PALAVRAS_PEDIDO_IGNORAR.has(t));
}
/* Casamento por PALAVRA INTEIRA (com tolerância a um erro de digitação
   em palavra longa e a plural simples). Nunca por pedaço de palavra:
   foi assim que "Amado Batista Amar Amar" tocou Zezé Di Camargo —
   "amar" casava dentro de "amado", "batista" faltando era ignorado e
   a cobertura passava do limite (21/12/2026). */
function tokenCasaPedido(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a + "s" === b || b + "s" === a)) return true;
  /* Palavra de 4 letras com 1 letra trocada tambem casa ("amar" x
     "amor", como o Alex escreveu "Tanto Amar"); "amar" x "amado"
     continua nao casando (distancia 2), entao o Zeze nao volta. */
  if (Math.min(a.length, b.length) >= 4 && distanciaPedido(a, b) <= 1) return true;
  return false;
}
function coberturaTokensPedido(tokens, conjunto) {
  const lista = conjunto instanceof Set ? [...conjunto] : (conjunto || []);
  let achados = 0, exatos = 0;
  for (const token of tokens || []) {
    if (lista.includes(token)) { achados++; exatos++; continue; }
    if (lista.some(outro => tokenCasaPedido(token, outro))) achados++;
  }
  const total = (tokens || []).length;
  return { achados, exatos, total, cobertura: total ? achados / total : 0 };
}
const PARTES_GENERICAS_PEDIDO = new Set(("ao vivo cd dvd vol volume faixa track " +
  "sertanejo sertanejos pagode dance internacional musica musicas coletanea hits " +
  "sucesso sucessos varios artistas various artists desconhecido unknown " +
  "pedidos externos disparos texto").split(" "));
function parteGenericaPedido(texto) {
  const n = normalizarPedido(texto);
  if (!n || /^\d+$/.test(n)) return true;
  if (/^(cd|dvd|vol|volume|faixa|track)\s*\d*$/.test(n)) return true;
  return n.split(" ").every(t => PARTES_GENERICAS_PEDIDO.has(t) || /^\d+$/.test(t));
}
function partesComTracoPedido(texto) {
  /* Arquivo recem-enviado costuma vir "Amado_Batista_-_Tanto_Amar.mp3"
     ou sem espaco no traco: underline vira espaco antes de separar. */
  return String(texto || "").replace(/\.[a-z0-9]+$/i, "").replace(/_+/g, " ")
    .split(/\s*[-–—]\s*/).map(p => p.trim()).filter(Boolean);
}
/* Quem é o cantor neste arquivo: a tag artista, o pedaço antes do
   primeiro traço no nome do arquivo/título ("Amado Batista - Amar
   Amar.mp3") ou a pasta com nome de cantor. Sem inventar: só o que
   já está escrito no arquivo. */
function artistasCandidatoPedido(item) {
  const candidatos = [];
  const juntar = v => {
    const t = String(v || "").trim();
    if (t && !parteGenericaPedido(t) &&
        !candidatos.some(c => normalizarPedido(c) === normalizarPedido(t)))
      candidatos.push(t);
  };
  juntar(item.artista);
  const doArquivo = partesComTracoPedido(item.nome);
  if (doArquivo.length >= 2) juntar(doArquivo[0]);
  const doTitulo = partesComTracoPedido(item.titulo);
  if (doTitulo.length >= 2 && !String(item.artista || "").trim()) juntar(doTitulo[0]);
  for (const pasta of String(item.caminho || "").split("/").slice(0, -1))
    if (tokensSequenciaPedido(pasta).length >= 2) juntar(pasta);
  return candidatos;
}
/* Qual é o título neste arquivo: a tag título (sem repetir o cantor
   na frente) e o pedaço depois do traço no nome do arquivo. O nome
   inteiro do arquivo NÃO entra, senão palavra do cantor contaria
   como palavra do título. */
function titulosCandidatoPedido(item) {
  const titulos = [];
  const juntar = v => {
    const t = String(v || "").trim();
    if (t && !titulos.some(c => normalizarPedido(c) === normalizarPedido(t)))
      titulos.push(t);
  };
  const artistas = artistasCandidatoPedido(item).map(normalizarPedido);
  const semArtistaNaFrente = texto => {
    const partes = partesComTracoPedido(texto);
    if (partes.length >= 2 &&
        artistas.some(a => a && (a === normalizarPedido(partes[0]) ||
          coberturaTokensPedido(tokensSequenciaPedido(partes[0]),
            new Set(tokensSequenciaPedido(a))).cobertura === 1)))
      return partes.slice(1).join(" - ");
    return texto;
  };
  juntar(semArtistaNaFrente(item.titulo));
  const doArquivo = partesComTracoPedido(item.nome);
  if (doArquivo.length >= 2) juntar(doArquivo.slice(1).join(" - "));
  else juntar(item.nome);
  return titulos;
}
function artistasConhecidosPedido(itens) {
  const mapa = new Map();
  for (const item of itens || []) {
    if (!item || ehInsercaoPedido(item)) continue;
    for (const nome of artistasCandidatoPedido(item)) {
      const tokens = tokensSequenciaPedido(nome);
      if (!tokens.length || (tokens.length === 1 && tokens[0].length < 4)) continue;
      const chave = tokens.join(" ");
      if (!mapa.has(chave)) mapa.set(chave, { nome, tokens });
    }
  }
  return mapa;
}
/* Acha um cantor conhecido escrito no pedido ("musica do Amado
   Batista Amar Amar", "Preciso Ser Amado Zeze Di Camargo e Luciano"):
   o nome mais longo que aparece inteiro, na ordem. */
function acharArtistaConhecidoPedido(sequencia, conhecidos) {
  let melhor = null;
  for (const artista of conhecidos.values()) {
    const alvo = artista.tokens;
    if (alvo.length > sequencia.length) continue;
    for (let i = 0; i + alvo.length <= sequencia.length; i++) {
      if (!alvo.every((t, j) => tokenCasaPedido(t, sequencia[i + j]))) continue;
      if (!melhor || alvo.length > melhor.tokens.length ||
          (alvo.length === melhor.tokens.length && i < melhor.inicio))
        melhor = { nome: artista.nome, tokens: alvo, inicio: i, fim: i + alvo.length };
      break;
    }
  }
  return melhor;
}
/* Entende o pedido: "Cantor - Música" (ou o contrário), cantor
   conhecido no meio da frase, ou texto livre. O que sobra depois do
   cantor é o título pedido. */
function analisarPedido(pedido, itens) {
  const sequencia = tokensSequenciaPedido(pedido);
  const conhecidos = artistasConhecidosPedido(itens);
  const lados = String(pedido || "").split(/\s+[-–—]\s+/)
    .map(p => tokensSequenciaPedido(p)).filter(p => p.length);
  let artistaPedido = null, tituloTokens = null, hipotesesDash = null;
  if (lados.length >= 2) {
    const ladoArtista = lados.map(lado => {
      const achado = acharArtistaConhecidoPedido(lado, conhecidos);
      return achado && achado.inicio === 0 && achado.fim === lado.length
        ? achado : null;
    });
    const indice = ladoArtista.findIndex(Boolean);
    if (indice >= 0) {
      artistaPedido = ladoArtista[indice];
      tituloTokens = lados.filter((_, i) => i !== indice).flat();
    } else {
      /* Nenhum lado é cantor conhecido: vale qualquer ordem, mas os
         dois lados têm que casar — um no cantor, outro no título. */
      hipotesesDash = [
        { artistaTokens: lados[0], tituloTokens: lados.slice(1).flat() },
        { artistaTokens: lados.slice(1).flat(), tituloTokens: lados[0] }
      ];
      tituloTokens = lados.slice(1).flat();
    }
  }
  if (!artistaPedido && !hipotesesDash) {
    const achado = acharArtistaConhecidoPedido(sequencia, conhecidos);
    if (achado) {
      artistaPedido = achado;
      tituloTokens = sequencia.filter((_, i) => i < achado.inicio || i >= achado.fim);
    } else tituloTokens = sequencia;
  }
  return { sequencia, tokens: [...new Set(sequencia)], artistaPedido,
    tituloTokens: [...new Set(tituloTokens || [])],
    tituloSequencia: tituloTokens || [], hipotesesDash };
}
function pontuarPedido(pedido, item, analise) {
  if (!item || ehInsercaoPedido(item))
    return { pontos: -1, cobertura: 0, achados: 0, totalTokens: 0,
      artistaOk: false, tituloOk: false, aceitavel: false };
  const a = analise || analisarPedido(pedido, [item]);
  const tokens = a.tokens;
  if (!tokens.length)
    return { pontos: -1, cobertura: 0, achados: 0, totalTokens: 0,
      artistaOk: false, tituloOk: false, aceitavel: false };
  const artistas = artistasCandidatoPedido(item);
  const titulos = titulosCandidatoPedido(item);
  const tokensArtista = new Set(artistas.flatMap(tokensSequenciaPedido));
  const tokensTitulo = new Set(titulos.flatMap(tokensSequenciaPedido));
  const tokensTudo = new Set([...tokensArtista, ...tokensTitulo]);
  const geral = coberturaTokensPedido(tokens, tokensTudo);
  const confereArtista = tokensArtistaPedido => !!tokensArtistaPedido.length &&
    artistas.some(nome => coberturaTokensPedido(tokensArtistaPedido,
      new Set(tokensSequenciaPedido(nome))).cobertura === 1);
  const confereTitulo = tokensTituloPedido => !!tokensTituloPedido.length &&
    titulos.some(titulo => {
      const tokensCandidato = tokensSequenciaPedido(titulo);
      const cobertura = coberturaTokensPedido(tokensTituloPedido,
        new Set(tokensCandidato));
      if (cobertura.cobertura !== 1) return false;
      /* Semelhança sem nenhuma palavra exata não decide sozinha se o
         título tem palavra a mais: "Amar Amar" não pode virar
         "Tanto Amor" só porque amar~amor. Com âncora exata
         ("Tanto Amar" -> "Tanto Amor") continua valendo. */
      if (cobertura.exatos === 0 &&
          tokensCandidato.length > tokensTituloPedido.length) return false;
      return true;
    });
  let artistaOk = false, tituloOk = false, artistaExato = false, tituloExato = false;
  if (a.hipotesesDash) {
    for (const h of a.hipotesesDash) {
      const okA = confereArtista(h.artistaTokens);
      const okT = confereTitulo(h.tituloTokens);
      if (okA && okT) { artistaOk = true; tituloOk = true; }
      else { artistaOk = artistaOk || okA; tituloOk = tituloOk || okT; }
    }
  } else {
    if (a.artistaPedido) {
      artistaOk = confereArtista(a.artistaPedido.tokens);
      artistaExato = artistas.some(nome =>
        normalizarPedido(nome) === a.artistaPedido.tokens.join(" "));
    }
    if (a.tituloTokens.length) {
      tituloOk = confereTitulo(a.tituloTokens);
      const fraseTitulo = a.tituloSequencia.join(" ");
      tituloExato = titulos.some(t => normalizarPedido(t) === fraseTitulo);
    }
  }
  /* Musica recem-enviada pode ainda nao ter tag de cantor/titulo no
     servidor: se o cantor pedido e o titulo estao escritos palavra
     por palavra no caminho/nome do arquivo (pasta nova do Alex,
     "Amado Batista Tanto Amar.mp3"), vale como casamento. Titulo e
     conferido sem as palavras do cantor, para palavra do cantor nao
     contar como titulo; titulo parecido de outro cantor segue fora. */
  if (a.artistaPedido && !artistaOk) {
    const tokensCaminho = tokensSequenciaPedido(
      String(item.caminho || item.nome || "").replace(/\.[a-z0-9]+$/i, ""));
    const resto = [...tokensCaminho];
    const tiraUma = token => {
      const i = resto.findIndex(t => tokenCasaPedido(token, t));
      if (i < 0) return false;
      resto.splice(i, 1);
      return true;
    };
    if (a.artistaPedido.tokens.every(tiraUma)) {
      artistaOk = true;
      if (a.tituloTokens.length && !tituloOk) {
        const coberturaCaminho = coberturaTokensPedido(a.tituloTokens, new Set(resto));
        if (coberturaCaminho.cobertura === 1 &&
            (coberturaCaminho.exatos > 0 || resto.length <= a.tituloTokens.length))
          tituloOk = true;
      }
    }
  }
  let pontos = geral.cobertura * 40;
  if (artistaOk) pontos += 60 + (artistaExato ? 20 : 0);
  if (tituloOk) pontos += 60 + (tituloExato ? 40 : 0);
  const consulta = normalizarPedido(pedido);
  const tudoTexto = normalizarPedido([item.artista, item.titulo, item.nome].join(" "));
  if (consulta && tudoTexto.includes(consulta)) pontos += 50;
  /* Cantor pedido que não é o cantor do arquivo: nunca aceita, por
     mais que o título tenha palavra parecida. */
  if ((a.artistaPedido || a.hipotesesDash) && !artistaOk) pontos -= 80;
  if (a.tituloTokens.length && !tituloOk) pontos -= 40;
  const tituloTexto = normalizarPedido(titulos.join(" "));
  const pedidoTexto = normalizarPedido(pedido);
  for (const marca of ["ao vivo", "pot pourri", "medley"])
    if (tituloTexto.includes(marca) && !pedidoTexto.includes(marca)) pontos -= 12;
  if (/\b(cd|dvd)\s*\d+\b/.test(tituloTexto)) pontos -= 8;
  if (item.duracao && item.duracao < 45) pontos -= 100;
  if (item.duracao && item.duracao >= 120 && item.duracao <= 420) pontos += 5;
  let aceitavel = false;
  if (!(item.duracao && item.duracao < 45)) {
    if (a.hipotesesDash) aceitavel = artistaOk && tituloOk;
    else if (a.artistaPedido && a.tituloTokens.length) aceitavel = artistaOk && tituloOk;
    else if (a.artistaPedido) aceitavel = artistaOk;
    else if (tokens.length === 1)
      aceitavel = tokensTudo.has(tokens[0]);
    else aceitavel = geral.cobertura === 1 && geral.exatos >= geral.total - 1;
  }
  return { pontos, cobertura: geral.cobertura, achados: geral.achados,
    totalTokens: tokens.length, artistaOk, tituloOk, artistaExato,
    tituloExato, aceitavel };
}
function escolherMusicaPedido(pedido, itens) {
  const analise = analisarPedido(pedido, itens);
  const avaliados = (itens || []).map(item => ({ item, ...pontuarPedido(pedido, item, analise) }))
    .filter(x => x.pontos > 0)
    .sort((x, y) => y.pontos - x.pontos || y.cobertura - x.cobertura);
  const sugestoesDe = lista => [...new Set(lista.map(x => rotuloMusicaPedido(x.item)))].slice(0, 3);
  const aceitaveis = avaliados.filter(x => x.aceitavel);
  const melhor = avaliados[0] || null;
  if (!aceitaveis.length)
    return { escolhida: null, melhor, analise, motivo: "nao-achou",
      sugestoes: sugestoesDe(avaliados) };
  const topo = aceitaveis[0];
  const identidade = x => normalizarPedido(
    (artistasCandidatoPedido(x.item)[0] || "") + " " +
    (titulosCandidatoPedido(x.item)[0] || ""));
  const outra = aceitaveis.find(x => identidade(x) !== identidade(topo));
  /* Casamento forte (cantor + título, ou título exato) decide. Sem
     isso, duas músicas diferentes empatadas = pedido ambíguo: não
     toca a errada, pede o cantor. Pedido só do cantor aceita uma
     música dele (a mais limpa vem primeiro na pontuação). */
  const forte = !!((analise.artistaPedido && analise.tituloTokens.length &&
      topo.artistaOk && topo.tituloOk) ||
    (analise.hipotesesDash && topo.artistaOk && topo.tituloOk) ||
    (analise.artistaPedido && !analise.tituloTokens.length && topo.artistaOk));
  if (outra && !forte && topo.pontos - outra.pontos < 10)
    return { escolhida: null, melhor: topo, analise, motivo: "ambiguo",
      sugestoes: sugestoesDe(aceitaveis) };
  return { escolhida: topo.item, melhor: topo, analise, motivo: "achou",
    sugestoes: sugestoesDe(avaliados) };
}

/* ---------- busca fora da biblioteca ----------
   Se a música certa não está no servidor do Alex, procuramos fora e
   importamos para a biblioteca dele, para tocar na fila igual às
   outras. Só entra áudio que a fonte libera para baixar e reusar
   (licença Creative Commons BY/BY-SA/BY-ND, CC0 ou domínio público
   no Internet Archive), com cantor e título casando palavra por
   palavra — nada de baixar áudio de página de vídeo/streaming
   (YouTube e afins não entregam o arquivo e os termos deles não
   permitem baixar para tocar na rádio). Não achando com licença,
   o pedido fica anotado para o Alex subir a música. */
function licencaExternaPermitida(licenca) {
  const texto = String(licenca || "").toLowerCase();
  if (!texto) return false;
  if (texto.includes("creativecommons.org/publicdomain/zero") ||
      texto.includes("creativecommons.org/publicdomain/mark") ||
      texto.includes("public domain")) return true;
  return /creativecommons\.org\/licenses\/(by|by-sa|by-nd)(\/|$)/.test(texto);
}
function duracaoExternaSegundos(v) {
  if (typeof v === "number" && v > 0) return v;
  const texto = String(v || "").trim();
  if (/^\d+(\.\d+)?$/.test(texto)) return Number(texto);
  const partes = texto.split(":").map(Number);
  if (partes.length >= 2 && partes.every(n => Number.isFinite(n)))
    return partes.reduce((total, n) => total * 60 + n, 0);
  return null;
}
async function fetchJsonExterno(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000),
    headers: { "User-Agent": "RO2015-PedidoAutomatico/1.0 (radiooliveira2015.com.br)",
      "Accept": "application/json" } });
  if (!r.ok) throw new Error("A busca externa respondeu com erro " + r.status + ".");
  return r.json();
}
function candidatoExternoConfere(pedido, analise, artista, titulo) {
  const item = { artista: artista || "", titulo: titulo || "", nome: "", caminho: "" };
  return pontuarPedido(pedido, item, analise).aceitavel;
}
async function encontrarMusicaExterna(pedido, analise) {
  const a = analise || analisarPedido(pedido, []);
  if (!a.artistaPedido && !a.hipotesesDash && a.tokens.length < 2) return null;
  const artistaBusca = a.artistaPedido ? a.artistaPedido.tokens.join(" ")
    : a.hipotesesDash ? a.hipotesesDash[0].artistaTokens.join(" ") : "";
  const tituloBusca = a.tituloTokens.join(" ");
  const consultas = [];
  if (artistaBusca && tituloBusca)
    consultas.push('creator:("' + artistaBusca + '") AND title:("' + tituloBusca + '")');
  consultas.push(a.tokens.join(" "));
  for (const consulta of [...new Set(consultas.filter(Boolean))]) {
    const url = new URL("https://archive.org/advancedsearch.php");
    url.searchParams.set("q", "(" + consulta + ") AND mediatype:audio");
    for (const campo of ["identifier", "title", "creator", "licenseurl"])
      url.searchParams.append("fl[]", campo);
    url.searchParams.set("rows", "12");
    url.searchParams.set("output", "json");
    const busca = await fetchJsonExterno(url.toString());
    const docs = (busca && busca.response && busca.response.docs) || [];
    for (const doc of docs.slice(0, 6)) {
      const identificador = String((doc && doc.identifier) || "").trim();
      if (!identificador || !/^[A-Za-z0-9._-]+$/.test(identificador)) continue;
      const criadorDoc = Array.isArray(doc.creator) ? doc.creator.join(", ") : doc.creator;
      if (!licencaExternaPermitida(doc.licenseurl) &&
          !candidatoExternoConfere(pedido, a, criadorDoc, doc.title)) continue;
      let meta;
      try {
        meta = await fetchJsonExterno(
          "https://archive.org/metadata/" + encodeURIComponent(identificador));
      } catch { continue; }
      const dados = (meta && meta.metadata) || {};
      const licenca = dados.licenseurl || doc.licenseurl;
      if (!licencaExternaPermitida(licenca)) continue;
      const artista = String(Array.isArray(dados.creator)
        ? dados.creator.join(", ") : (dados.creator || criadorDoc || "")).trim();
      const titulo = String(dados.title || doc.title || "").trim();
      if (!candidatoExternoConfere(pedido, a, artista, titulo)) continue;
      const arquivos = (Array.isArray(meta.files) ? meta.files : [])
        .map(f => ({ nome: String((f && f.name) || ""),
          tamanho: Number(f && f.size) || 0,
          duracao: duracaoExternaSegundos(f && f.length) }))
        .filter(f => /\.(mp3|ogg|flac|m4a)$/i.test(f.nome) &&
          f.tamanho >= 200 * 1024 && f.tamanho <= 15 * 1024 * 1024 &&
          (!f.duracao || (f.duracao >= 60 && f.duracao <= 720)))
        .sort((x, y) =>
          (/\.mp3$/i.test(y.nome) ? 1 : 0) - (/\.mp3$/i.test(x.nome) ? 1 : 0) ||
          x.tamanho - y.tamanho);
      const arquivo = arquivos[0];
      if (!arquivo) continue;
      return { identificador, artista, titulo, licenca,
        arquivo: arquivo.nome, tamanho: arquivo.tamanho,
        duracao: arquivo.duracao, fonte: "Internet Archive",
        urlDownload: "https://archive.org/download/" +
          encodeURIComponent(identificador) + "/" +
          arquivo.nome.split("/").map(encodeURIComponent).join("/") };
    }
  }
  return null;
}
function audioExternoValido(buf, nome) {
  if (!buf || buf.length < 200 * 1024) return false;
  const ext = String(nome || "").toLowerCase().split(".").pop();
  if (ext === "mp3")
    return buf.toString("ascii", 0, 3) === "ID3" ||
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  if (ext === "ogg") return buf.toString("ascii", 0, 4) === "OggS";
  if (ext === "flac") return buf.toString("ascii", 0, 4) === "fLaC";
  if (ext === "m4a") return buf.toString("ascii", 4, 8) === "ftyp";
  return false;
}
async function importarMusicaExterna(candidata, itens) {
  const ext = String(candidata.arquivo || "").toLowerCase().split(".").pop();
  const slug = normalizarPedido(candidata.artista + " " + candidata.titulo)
    .replace(/ /g, "-").slice(0, 80) || "musica-pedida";
  const marca = crypto.createHash("sha1")
    .update(candidata.identificador + "/" + candidata.arquivo)
    .digest("hex").slice(0, 8);
  const nome = slug + "-" + marca + "." + ext;
  const destino = "pedidos-externos/" + nome;
  const existente = (itens || []).find(i => i.caminho === destino);
  if (existente) return { ...existente, externa: true, fonte: candidata.fonte };
  const baixado = await baixarUrlPublica(candidata.urlDownload, 15 * 1024 * 1024);
  if (!audioExternoValido(baixado.buf, nome))
    throw new Error("O arquivo externo não veio como áudio válido. Nada foi importado.");
  const enviado = await azura("POST", S + "/files",
    { path: destino, file: baixado.buf.toString("base64") });
  let arquivoId = Number(enviado && (enviado.id ||
    (enviado.media && enviado.media.id))) || null;
  let uniqueId = (enviado && (enviado.unique_id ||
    (enviado.media && enviado.media.unique_id))) || null;
  if (!arquivoId) {
    const achado = (await listarArquivosPasta("pedidos-externos"))
      .find(i => i.nome === nome);
    if (achado) { arquivoId = achado.id; uniqueId = achado.uniqueId || uniqueId; }
  }
  if (!arquivoId)
    throw new Error("A música externa foi enviada, mas não achei o arquivo no servidor para enfileirar.");
  await aplicarMetadados(arquivoId,
    { title: candidata.titulo, artist: candidata.artista })
    .catch(e => logPainel("Pedido externo: título/artista não salvaram: " + e.message));
  cacheBibliotecaPedidos.quando = 0; /* próxima busca já enxerga a importada */
  logPainel("Pedido automático importou de fora (" + candidata.fonte + ", " +
    candidata.licenca + "): " + candidata.artista + " - " + candidata.titulo + ".");
  return { id: arquivoId, uniqueId, nome, caminho: destino,
    titulo: candidata.titulo, artista: candidata.artista,
    duracao: candidata.duracao, playlists: null,
    externa: true, fonte: candidata.fonte };
}

/* Mesmo pedido repetido não chama a busca externa toda hora nem
   importa duplicado: tentativa em andamento é reaproveitada e
   "não achei fora" fica guardado por 30 minutos. */
const cacheBuscaExternaPedido = new Map();
async function buscarEImportarMusicaExterna(pedido, analise, itens) {
  const chave = normalizarPedido(pedido);
  const guardado = cacheBuscaExternaPedido.get(chave);
  if (guardado && guardado.promessa) return guardado.promessa;
  if (guardado && Date.now() - guardado.quando < 30 * 60 * 1000) return null;
  const promessa = (async () => {
    const candidata = await encontrarMusicaExterna(pedido, analise);
    return candidata ? importarMusicaExterna(candidata, itens) : null;
  })();
  cacheBuscaExternaPedido.set(chave, { promessa, quando: Date.now() });
  try {
    const item = await promessa;
    if (item) cacheBuscaExternaPedido.delete(chave);
    else cacheBuscaExternaPedido.set(chave, { quando: Date.now() });
    return item;
  } catch (e) {
    cacheBuscaExternaPedido.set(chave, { quando: Date.now() });
    throw e;
  } finally {
    if (cacheBuscaExternaPedido.size > 200)
      cacheBuscaExternaPedido.delete(cacheBuscaExternaPedido.keys().next().value);
  }
}
let cacheBibliotecaPedidos = { quando: 0, itens: [], promessa: null };
let geracaoCacheBiblioteca = 0;
let ultimaRecargaForcadaPedidos = 0;
/* Musica recem-enviada tem que ser achada na hora: enviar/importar/
   mover/apagar/renomear pelo painel limpa os caches da biblioteca
   (e o "nao achei fora"), senao o pedido procurava numa lista de
   ate 15 minutos atras, de antes do envio (21/12/2026). */
function invalidarCacheBiblioteca() {
  geracaoCacheBiblioteca++;
  cacheBibliotecaPedidos.quando = 0;
  cacheBibliotecaPedidos.itens = [];
  cacheBuscaBiblioteca = { quando: 0, itens: [] };
  cacheBuscaExternaPedido.clear();
}
async function carregarBibliotecaPedidos(forcar) {
  if (!forcar && Date.now() - cacheBibliotecaPedidos.quando < 15 * 60 * 1000 &&
      cacheBibliotecaPedidos.itens.length) return cacheBibliotecaPedidos.itens;
  if (cacheBibliotecaPedidos.promessa) return cacheBibliotecaPedidos.promessa;
  const geracao = geracaoCacheBiblioteca;
  cacheBibliotecaPedidos.promessa = (async () => {
    const { pastas } = await listarPastasBiblioteca();
    const vistos = new Map();
    /* Varre tambem subpasta descoberta na listagem: pasta nova criada
       dentro de outra nao pode ficar fora da busca mesmo se a lista
       de pastas do servidor ainda nao mostrar ela. */
    const filaPastas = [...new Set(pastas)];
    const pastasVistas = new Set(filaPastas);
    for (let i = 0; i < filaPastas.length;) {
      const lotePastas = filaPastas.slice(i, i + 3);
      i += lotePastas.length;
      const lote = await Promise.all(lotePastas.map(pasta =>
        listarArquivosPasta(pasta).catch(e => {
          logPainel("Pedido automático: não consegui ler a pasta " +
            (pasta || "raiz") + ": " + e.message);
          return [];
        })));
      for (const parte of lote) {
        for (const sub of (parte.subpastas || []))
          if (!pastasVistas.has(sub)) { pastasVistas.add(sub); filaPastas.push(sub); }
        for (const item of parte)
          if (item.id && !vistos.has(item.id)) vistos.set(item.id, item);
      }
    }
    const itens = [...vistos.values()].filter(item => !ehInsercaoPedido(item));
    if (!itens.length) throw new Error("A biblioteca do servidor não respondeu agora.");
    /* Se algo foi enviado durante esta leitura, a lista pode ter
       nascido antes do envio: devolve ela, mas nao guarda como
       cache fresco. */
    cacheBibliotecaPedidos = { quando: geracao === geracaoCacheBiblioteca ? Date.now() : 0,
      itens: geracao === geracaoCacheBiblioteca ? itens : [], promessa: null };
    return itens;
  })();
  try { return await cacheBibliotecaPedidos.promessa; }
  catch (e) { cacheBibliotecaPedidos.promessa = null; throw e; }
}
function ehPlaylistInsercao(pl) {
  const nome = String((pl && pl.name) || "").trim();
  return /^(vinhetas|hora certa.*|disparos de texto|comerciais?|spots?|jingles?|propagandas?)$/i.test(nome);
}
let promessaPlaylistsPedidos = null;
let playlistsPedidosLiberadas = { quando: 0, ids: new Set() };
async function garantirPlaylistsPedidos(ids) {
  /* Música sem playlist nenhuma: não há o que ligar aqui (quem garante
     o pedido é a playlist Pedidos dos Ouvintes). Antes, lista vazia
     caía no "liga todas" e gravava dezenas de playlists de uma vez a
     cada pedido, pesando no servidor e trancando a música no ar
     (21/12/2026). */
  if (Array.isArray(ids) && !ids.length) return [];
  /* Já conferidas há pouco: não lista as playlists de novo a cada
     pedido (peso no servidor pequeno = música trancando). */
  if (Array.isArray(ids) && ids.length &&
      Date.now() - playlistsPedidosLiberadas.quando < 10 * 60 * 1000 &&
      ids.every(id => playlistsPedidosLiberadas.ids.has(Number(id))))
    return [];
  const alvo = Array.isArray(ids) && ids.length
    ? new Set(ids.map(Number).filter(Boolean)) : null;
  /* Com a música já escolhida, liga só a(s) playlist(s) dela: rápido e
     sem mexer nas outras. Sem alvo, liga todas as de música.
     IMPORTANTE: as playlists da grade são agendadas (type diferente de
     "default") e é nelas que as músicas moram — liberar só playlist
     comum deixava a música pedida fora dos pedidos e o servidor
     recusava (21/12/2026). Só inserção (vinheta, hora certa, disparo,
     comercial) fica de fora. */
  if (!alvo && promessaPlaylistsPedidos) return promessaPlaylistsPedidos;
  const trabalho = (async () => {
    const lista = await listarPlaylists();
    const pendentes = lista.filter(pl =>
      (!alvo || alvo.has(Number(pl.id))) &&
      !ehPlaylistInsercao(pl) &&
      !(pl.is_jingle && !/^pedidos dos ouvintes$/i.test(String(pl.name || "").trim())) &&
      !pl.include_in_requests);
    const ajustadas = [];
    for (const pl of pendentes) {
      await atualizarPlaylist(pl.id, { include_in_requests: true });
      ajustadas.push(pl.name);
    }
    if (ajustadas.length)
      logPainel("Pedido automático ligado nas playlists: " + ajustadas.join(", ") + ".");
    for (const pl of lista)
      if (pl.include_in_requests || ajustadas.includes(pl.name))
        playlistsPedidosLiberadas.ids.add(Number(pl.id));
    playlistsPedidosLiberadas.quando = Date.now();
    return ajustadas;
  })();
  if (alvo) return trabalho;
  promessaPlaylistsPedidos = trabalho;
  try { return await promessaPlaylistsPedidos; }
  catch (e) { promessaPlaylistsPedidos = null; throw e; }
}
/* Playlist própria dos pedidos: garante que qualquer música da
   biblioteca possa ser pedida — mesmo se ela só estiver numa playlist
   agendada desligada fora do horário, ou em nenhuma playlist. Sem
   isto o servidor recusa com "cannot be requested".
   O tipo TEM que ser "custom" (avançada): playlist avançada nunca
   toca sozinha, quem dispara é o pedido. Antes era
   "once_per_x_songs" com play_per_songs=10000 achando que nunca
   tocaria — mas o servidor entende o contrário: se a playlist não
   tocou nas últimas 10.000 músicas, ela está "na hora" de tocar.
   Foi assim que em 21/12/2026 a música pedida tocou e logo depois
   repetiu sozinha, vinda desta playlist (is_request=false), mesmo
   com o bloqueio de 1 hora barrando novos pedidos. */
const CAMPOS_PLAYLIST_PEDIDOS_OUVINTE = {
  name: "Pedidos dos Ouvintes",
  type: "custom",
  is_enabled: true,
  is_jingle: true,
  include_in_requests: true,
  include_in_on_demand: false,
  include_in_automation: false,
  avoid_duplicates: true
};
/* Compara campos sem tropeçar em tipo (servidor pode devolver
   número/texto ou 1/true): gravar a playlist de novo sem precisar
   faz o servidor remontar a configuração e a música trancar. */
function playlistDiverge(playlist, campos) {
  return Object.entries(campos).some(([campo, valor]) => {
    const atual = playlist ? playlist[campo] : undefined;
    if (typeof valor === "boolean") return !!atual !== valor;
    if (typeof valor === "number") return Number(atual) !== valor;
    return String(atual == null ? "" : atual) !== String(valor);
  });
}
/* Cache curto das playlists do sistema: conferir no servidor a cada
   pedido era uma lista de playlists a mais pesando no servidor
   pequeno enquanto a música tocava (tranco). 5 minutos bastam; a
   garantia de 30 em 30 minutos abaixo confere de verdade. */
let cachePlaylistPedidos = { quando: 0, playlist: null };
let cachePlaylistDisparos = { quando: 0, playlist: null };
async function garantirPlaylistPedidosOuvinte(forcar) {
  if (!forcar && cachePlaylistPedidos.playlist &&
      Date.now() - cachePlaylistPedidos.quando < 5 * 60 * 1000)
    return cachePlaylistPedidos.playlist;
  const lista = await listarPlaylists();
  let playlist = lista.find(p =>
    /^pedidos dos ouvintes$/i.test(String(p.name || "").trim())) || null;
  if (!playlist) {
    playlist = await azura("POST", S + "/playlists",
      Object.assign({ play_per_songs: 10000 }, CAMPOS_PLAYLIST_PEDIDOS_OUVINTE));
  } else if (playlistDiverge(playlist, CAMPOS_PLAYLIST_PEDIDOS_OUVINTE)) {
    playlist = await atualizarPlaylist(playlist.id, CAMPOS_PLAYLIST_PEDIDOS_OUVINTE);
  }
  if (!playlist || !playlist.id)
    throw new Error("Não consegui preparar a playlist Pedidos dos Ouvintes no servidor.");
  /* Sem "interrupt": cortaria a música que está tocando. */
  const opcoesBackend = Array.isArray(playlist.backend_options)
    ? playlist.backend_options : [];
  if (opcoesBackend.includes("interrupt")) {
    try {
      playlist = await atualizarPlaylist(playlist.id,
        { backend_options: opcoesBackend.filter(o => o !== "interrupt") });
    } catch (e) {
      logPainel("Não consegui tirar o interrupt da playlist de pedidos: " + e.message);
    }
  }
  cachePlaylistPedidos = { quando: Date.now(), playlist };
  return playlist;
}
async function liberarMusicaParaPedido(item) {
  /* Coloca a música escolhida na playlist de pedidos (preservando as
     playlists que ela já tem) e libera as playlists dela. Qualquer
     falha aqui é registrada, mas não cancela o pedido: a outra via
     pode funcionar sozinha. */
  try {
    const playlist = await garantirPlaylistPedidosOuvinte();
    const atribuicao = await atribuirArquivosPlaylist(
      [{ id: item.id, nome: item.nome, playlists: null }], playlist.id);
    if (atribuicao.falhas.length)
      logPainel("Pedido automático: não consegui colocar a música na " +
        "playlist de pedidos: " + atribuicao.falhas[0].erro);
  } catch (e) {
    logPainel("Pedido automático: playlist de pedidos não conferiu: " + e.message);
  }
  await garantirPlaylistsPedidos(item.playlists).catch(e =>
    logPainel("Pedido automático: playlists não conferiram: " + e.message));
}
/* O AutoDJ monta a fila algumas músicas à frente: sem limpar essa
   fila já montada, o pedido só tocava depois de todas elas (foi o que
   o Alex viu em 21/12/2026: pediu no site e não tocou). Depois de
   enfileirar anúncio + música, tiramos da fila as músicas comuns ainda
   não enviadas ao AutoDJ, para ele remontar a fila começando pelo
   pedido. Nunca apaga pedido de ouvinte, vinheta, hora certa, disparo
   nem comercial, e não mexe no item já enviado ao AutoDJ (a próxima
   música já carregada pode tocar antes do anúncio — no máximo uma). */
function itensDaFila(dados) {
  return Array.isArray(dados) ? dados
    : (dados && (dados.rows || dados.items || dados.queue)) || [];
}
function itemProtegidoDaFila(item) {
  if (!item || item.is_request || item.sent_to_autodj || item.is_played) return true;
  const nomePlaylist = typeof item.playlist === "string" ? item.playlist
    : (item.playlist && item.playlist.name) || "";
  const texto = normalizarPedido([nomePlaylist,
    item.song && item.song.title, item.song && item.song.artist].join(" "));
  return /(^| )(vinheta|vinhetas|hora certa|disparo|disparos|comercial|comerciais|spot|spots|jingle|jingles|propaganda|propagandas)( |$)/.test(texto);
}
/* A mesma música pedida já montada na fila como item comum (não
   pedido): é a cópia que fazia ela repetir logo depois de tocar
   (21/12/2026). Casa pelo arquivo ou por cantor + título limpos. */
function ehCopiaDaMusicaPedida(item, escolhida) {
  if (!item || !escolhida || item.is_request || item.is_played) return false;
  const m = item.media || item.song || item;
  if (escolhida.id &&
      String(item.media_id || m.media_id || m.id || "") === String(escolhida.id))
    return true;
  if (escolhida.uniqueId &&
      String(m.unique_id || item.unique_id || m.id || "") === String(escolhida.uniqueId))
    return true;
  const tituloAlvo = normalizarPedido(limparNomeFalado(escolhida.titulo || "",
    escolhida.artista || ""));
  const artistaAlvo = normalizarPedido(limparNomeFalado(escolhida.artista || ""));
  if (!tituloAlvo) return false;
  const tituloItem = normalizarPedido(limparNomeFalado(m.title || m.titulo || "",
    m.artist || m.artista || ""));
  const artistaItem = normalizarPedido(limparNomeFalado(m.artist || m.artista || ""));
  return tituloItem === tituloAlvo &&
    (!artistaAlvo || !artistaItem || artistaItem === artistaAlvo);
}
function itemFilaEhMedia(item, media) {
  if (!item || !media) return false;
  const m = item.media || item.song || item;
  if (media.id && String(item.media_id || m.media_id || "") === String(media.id))
    return true;
  const unique = media.uniqueId || media.unique_id;
  return !!(unique &&
    String(m.unique_id || item.unique_id || m.id || "") === String(unique));
}
/* Tira o anúncio da fila quando a música não entrou (ou já estava
   pedida): anúncio órfão falaria o nome do ouvinte sem a música, e
   anúncio duplicado repetiria o nome no ar (21/12/2026). Só tira se
   ainda não foi enviado ao AutoDJ; devolve se conseguiu. */
async function removerAnuncioDaFila(anuncioMedia) {
  if (!anuncioMedia) return false;
  try {
    const itens = itensDaFila(await azura("GET", S + "/queue"));
    const alvo = itens.find(i => i && i.id && i.is_request && !i.is_played &&
      itemFilaEhMedia(i, anuncioMedia));
    if (!alvo || alvo.sent_to_autodj) return false;
    await azura("DELETE", S + "/queue/" + encodeURIComponent(alvo.id));
    return true;
  } catch { return false; }
}
/* A mesma música já tocando ou já sendo a próxima: enfileirar o
   pedido faria ela tocar de novo logo em seguida (repetição que o
   bloqueio de pedidos sozinho não via, porque quem colocou foi a
   programação normal). */
async function musicaTocandoOuSeguinte(escolhida) {
  const r = await fetch(AZURA_URL + "/api/nowplaying/" +
    encodeURIComponent(SHORT_NAME), { signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  const d = await r.json();
  const confere = parte => !!(parte && parte.song &&
    ehCopiaDaMusicaPedida({ song: parte.song }, escolhida));
  if (confere(d && d.now_playing)) return "tocando";
  if (confere(d && d.playing_next)) return "seguinte";
  return null;
}
async function limparFilaParaPedido(escolhida, somenteDuplicadas, anuncioMedia) {
  let removidos = 0;
  try {
    const itens = itensDaFila(await azura("GET", S + "/queue"));
    /* Só tira música comum que está NA FRENTE do pedido. Apagar a
       fila inteira fazia o AutoDJ remontar tudo de uma vez e a
       música trancava no ar (21/12/2026); o que vem depois do
       pedido fica como está. Cópia da pedida sai de qualquer lugar. */
    const indicePedido = itens.findIndex(i => i && i.is_request && !i.is_played);
    /* Anúncio e música têm que ficar colados: item comum que a
       remontagem da fila enfiar entre os dois (vinheta, hora certa,
       outra música) sai daí — a fala anuncia e a pedida toca em
       seguida; vinheta/hora voltam no ciclo normal depois. Pedido
       de outro ouvinte entre os dois não é mexido. */
    const indiceAnuncio = anuncioMedia ? itens.findIndex(i =>
      i && i.is_request && !i.is_played && itemFilaEhMedia(i, anuncioMedia)) : -1;
    const indiceMusica = itens.findIndex(i =>
      i && i.is_request && !i.is_played && itemFilaEhMedia(i, escolhida));
    for (let posicao = 0; posicao < itens.length; posicao++) {
      const item = itens[posicao];
      if (!item || !item.id) continue;
      const copia = ehCopiaDaMusicaPedida(item, escolhida);
      const entreAnuncioEMusica = indiceAnuncio >= 0 &&
        indiceMusica > indiceAnuncio && posicao > indiceAnuncio &&
        posicao < indiceMusica && !item.is_request && !item.is_played;
      if (somenteDuplicadas && !copia && !entreAnuncioEMusica) continue;
      if (!copia && !entreAnuncioEMusica &&
          (indicePedido < 0 || posicao > indicePedido)) continue;
      /* Cópia da pedida sai mesmo se a playlist dela é protegida
         (vinheta etc. nunca é a música pedida); item já enviado ao
         AutoDJ não dá para tirar — esse é o limite honesto. */
      if ((copia || entreAnuncioEMusica)
          ? item.sent_to_autodj : itemProtegidoDaFila(item)) continue;
      try {
        await azura("DELETE", S + "/queue/" + encodeURIComponent(item.id));
        removidos++;
      } catch (e) {
        logPainel("Pedido automático: não consegui tirar um item da fila: " + e.message);
      }
    }
    if (removidos)
      logPainel("Pedido automático: tirei " + removidos +
        " música(s) já montada(s) da frente do pedido.");
  } catch (e) {
    logPainel("Pedido automático: não consegui limpar a fila montada: " + e.message);
  }
  return removidos;
}
/* ---------- bloqueio contra repetição (pedido do Alex, 21/12/2026) ----------
   O Júnior pediu a mesma música quatro vezes e ela tocou quatro
   vezes. O bloqueio antigo era de só 10 minutos, ficava só na memória
   (sumia quando o site reiniciava numa publicação) e a mesma pessoa
   podia pedir de novo a cada 45 segundos. Agora:
   - a MESMA música só entra uma vez; pedida de novo, só depois de
     1 hora (vale para qualquer ouvinte, site ou Telegram);
   - a MESMA pessoa (e o mesmo nome anunciado) só coloca um pedido
     que entra na fila por hora: pediu, só de novo depois de 1 hora,
     para não repetir nem a música nem o nome no ar;
   - tudo fica guardado em arquivo no volume (DATA_DIR), então
     sobrevive a reinício/publicação do site;
   - pedido em andamento reserva a música e a pessoa, para dois
     pedidos ao mesmo tempo não entrarem duplicados.
   A chave da pessoa chega já resumida (hash) do server.js: no site é
   o IP, no Telegram é a pessoa. Nunca guardamos IP nem conversa. */
const BLOQUEIO_MUSICA_PEDIDO_MS = 60 * 60 * 1000; /* 1 hora */
const INTERVALO_PESSOA_PEDIDO_MS = 60 * 60 * 1000; /* 1 hora */
const MAX_PEDIDOS_PESSOA_HORA = 1;
const BLOQUEIO_PEDIDOS_FILE = path.join(DATA_DIR, "pedidos-bloqueio.json");
let bloqueioPedidos = null; /* { musicas: {chave:{quando,rotulo}}, pessoas: {chave:[quando]} } */
const musicasPedidoEmAndamento = new Set();
const pessoasPedidoEmAndamento = new Set();
function carregarBloqueioPedidos() {
  if (bloqueioPedidos) return bloqueioPedidos;
  bloqueioPedidos = { musicas: {}, pessoas: {} };
  try {
    const lido = JSON.parse(fs.readFileSync(BLOQUEIO_PEDIDOS_FILE, "utf8"));
    if (lido && typeof lido === "object") {
      if (lido.musicas && typeof lido.musicas === "object")
        bloqueioPedidos.musicas = lido.musicas;
      if (lido.pessoas && typeof lido.pessoas === "object")
        bloqueioPedidos.pessoas = lido.pessoas;
    }
  } catch {}
  podarBloqueioPedidos(Date.now());
  return bloqueioPedidos;
}
function podarBloqueioPedidos(agora) {
  const b = bloqueioPedidos;
  if (!b) return;
  for (const [chave, registro] of Object.entries(b.musicas))
    if (!registro || !(Number(registro.quando) > 0) ||
        agora - Number(registro.quando) >= BLOQUEIO_MUSICA_PEDIDO_MS)
      delete b.musicas[chave];
  for (const [chave, horarios] of Object.entries(b.pessoas)) {
    const recentes = (Array.isArray(horarios) ? horarios : [])
      .map(Number).filter(t => t > 0 && agora - t < BLOQUEIO_MUSICA_PEDIDO_MS)
      .sort((a, c) => a - c);
    if (recentes.length) b.pessoas[chave] = recentes;
    else delete b.pessoas[chave];
  }
  /* Teto de segurança: nunca deixa o arquivo crescer sem fim. */
  const musicas = Object.entries(b.musicas)
    .sort((a, c) => Number(a[1].quando) - Number(c[1].quando));
  for (const [chave] of musicas.slice(0, Math.max(0, musicas.length - 1000)))
    delete b.musicas[chave];
  const pessoas = Object.entries(b.pessoas)
    .sort((a, c) => Math.max(...a[1]) - Math.max(...c[1]));
  for (const [chave] of pessoas.slice(0, Math.max(0, pessoas.length - 1000)))
    delete b.pessoas[chave];
}
function salvarBloqueioPedidos() {
  try {
    podarBloqueioPedidos(Date.now());
    const tmp = BLOQUEIO_PEDIDOS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(bloqueioPedidos));
    fs.renameSync(tmp, BLOQUEIO_PEDIDOS_FILE);
  } catch (e) {
    logPainel("Pedido automático: não consegui guardar o bloqueio de " +
      "repetição: " + e.message);
  }
}
/* Identidade da música para o bloqueio: o arquivo (unique_id/id) E o
   cantor + título limpos. Assim a mesma música em outro arquivo
   (cópia, "ao vivo", número de faixa) também fica bloqueada, sem
   bloquear música de outro cantor com o mesmo título. */
function chavesMusicaPedido(item) {
  const chaves = new Set();
  const unique = String((item && (item.uniqueId || item.unique_id)) || "").trim();
  const id = String((item && item.id) || "").trim();
  if (unique) chaves.add("arquivo:" + unique);
  if (id) chaves.add("id:" + id);
  const artista = normalizarPedido(limparNomeFalado((item && item.artista) || ""));
  const titulo = normalizarPedido(limparNomeFalado((item && item.titulo) || "",
    (item && item.artista) || ""));
  if (titulo) chaves.add("nome:" + artista + "|" + titulo);
  if (!chaves.size)
    chaves.add("nome:|" + normalizarPedido(rotuloMusicaPedido(item || {})));
  return [...chaves];
}
function registroBloqueioMusica(item, agora) {
  const b = carregarBloqueioPedidos();
  let maisRecente = null;
  for (const chave of chavesMusicaPedido(item)) {
    const registro = b.musicas[chave];
    if (registro && Number(registro.quando) > 0 &&
        agora - Number(registro.quando) < BLOQUEIO_MUSICA_PEDIDO_MS &&
        (!maisRecente || Number(registro.quando) > Number(maisRecente.quando)))
      maisRecente = registro;
  }
  return maisRecente;
}
function registrarBloqueioMusica(item, quando) {
  const b = carregarBloqueioPedidos();
  const registro = { quando, rotulo: rotuloMusicaPedido(item) };
  for (const chave of chavesMusicaPedido(item)) b.musicas[chave] = registro;
  salvarBloqueioPedidos();
}
/* null = pode pedir. Senão devolve quanto falta esperar. Só contam
   pedidos que ENTRARAM na fila: não achou, ambíguo ou bloqueado não
   gastam a vez da pessoa. */
function limitePessoaPedido(chavePessoa, agora) {
  if (!chavePessoa) return null;
  if (pessoasPedidoEmAndamento.has(chavePessoa))
    return { aguardarMs: 60 * 1000, emAndamento: true };
  const b = carregarBloqueioPedidos();
  const horarios = (Array.isArray(b.pessoas[chavePessoa])
    ? b.pessoas[chavePessoa] : [])
    .map(Number).filter(t => t > 0 && agora - t < BLOQUEIO_MUSICA_PEDIDO_MS)
    .sort((a, c) => a - c);
  const ultimo = horarios[horarios.length - 1];
  if (ultimo && agora - ultimo < INTERVALO_PESSOA_PEDIDO_MS)
    return { aguardarMs: ultimo + INTERVALO_PESSOA_PEDIDO_MS - agora };
  if (horarios.length >= MAX_PEDIDOS_PESSOA_HORA)
    return { aguardarMs: horarios[0] + BLOQUEIO_MUSICA_PEDIDO_MS - agora,
      maximoHora: true };
  return null;
}
function registrarPedidoPessoa(chavePessoa, quando) {
  if (!chavePessoa) return;
  const b = carregarBloqueioPedidos();
  const horarios = Array.isArray(b.pessoas[chavePessoa])
    ? b.pessoas[chavePessoa] : [];
  horarios.push(quando);
  b.pessoas[chavePessoa] = horarios;
  salvarBloqueioPedidos();
}
function itemCasaChavesBloqueio(item, chaves) {
  const m = (item && (item.media || item.song)) || item || {};
  const ids = [item && item.media_id, m.media_id].map(v => String(v || ""));
  const uniques = [m.unique_id, item && item.unique_id, m.id]
    .map(v => String(v || ""));
  const artistaItem = normalizarPedido(limparNomeFalado(m.artist || m.artista || ""));
  const tituloItem = normalizarPedido(limparNomeFalado(
    m.title || m.titulo || "", m.artist || m.artista || ""));
  return (chaves || []).some(chave => {
    if (chave.startsWith("arquivo:")) return uniques.includes(chave.slice(8));
    if (chave.startsWith("id:")) return ids.includes(chave.slice(3));
    if (chave.startsWith("nome:")) {
      const [artistaChave, tituloChave] = chave.slice(5).split("|");
      return !!tituloChave && tituloItem === tituloChave &&
        (!artistaChave || !artistaItem || artistaItem === artistaChave);
    }
    return false;
  });
}
/* Vigia da fila (21/12/2026, "deixa tudo corrigido pra não ter esse
   erro novamente"): mesmo com as playlists certas, a programação
   normal pode montar na fila uma cópia comum da música recém-pedida
   (ela também mora na playlist da grade) e ela repetiria logo depois
   de tocar. A cada 25s, se houver música bloqueada na última hora,
   tira da fila qualquer cópia comum dela ainda não enviada ao
   AutoDJ. O pedido em si (is_request) nunca é mexido, e depois que
   ele toca a programação normal segue como estava. Sem música
   bloqueada, nem consulta o servidor. */
let vigiaFilaPedidosRodando = false;
async function vigiaFilaPedidos() {
  if (!AZURA_KEY || vigiaFilaPedidosRodando) return 0;
  const agora = Date.now();
  const chaves = Object.entries(carregarBloqueioPedidos().musicas)
    .filter(([, r]) => r && agora - Number(r.quando) < BLOQUEIO_MUSICA_PEDIDO_MS)
    .map(([chave]) => chave);
  if (!chaves.length) return 0;
  vigiaFilaPedidosRodando = true;
  let removidos = 0;
  try {
    const itens = itensDaFila(await azura("GET", S + "/queue"));
    for (const item of itens) {
      if (!item || !item.id || item.is_request || item.is_played ||
          item.sent_to_autodj) continue;
      if (!itemCasaChavesBloqueio(item, chaves)) continue;
      try {
        await azura("DELETE", S + "/queue/" + encodeURIComponent(item.id));
        removidos++;
      } catch (e) {
        logPainel("Vigia da fila: não consegui tirar cópia repetida: " + e.message);
      }
    }
    if (removidos)
      logPainel("Vigia da fila: tirei " + removidos +
        " cópia(s) de música recém-pedida da fila, pra não repetir.");
  } catch (e) {
    logPainel("Vigia da fila falhou: " + e.message);
  } finally { vigiaFilaPedidosRodando = false; }
  return removidos;
}
function minutosEsperaPedido(ms) {
  return Math.max(1, Math.ceil(Number(ms || 0) / 60000));
}
function textoMinutosPedido(minutos) {
  return minutos + (minutos === 1 ? " minuto" : " minutos");
}
function nomeOuvinteAnuncio(nome) {
  const limpo = String(nome || "").replace(/https?:\/\/\S+/gi, " ")
    .replace(/[^\p{L}\p{M} .'-]/gu, " ").replace(/\s+/g, " ").trim();
  const nomeLimpo = limpo.split(" ").filter(Boolean).slice(0, 2).join(" ").slice(0, 40);
  if (!nomeLimpo || /\b(porra|caralho|merda|puta|puto|foda|fodase|buceta|cuzao|viado|bicha)\b/i
      .test(normalizarPedido(nomeLimpo))) return "ouvinte";
  return nomeLimpo;
}
/* Nome limpo para a voz falar sem embolar (21/12/2026, Alex: "a fala
   está meio embolada"). A etiqueta crua vem tipo "Zeze Di Camargo e
   Luciano - Ao Vivo - CD 1 - 12 - Preciso Ser Amado": número de
   faixa, CD, "ao vivo", nome do cantor repetido e parênteses viram
   uma fala corrida e confusa. Aqui sai só o que interessa ouvir:
   título e cantor, com "&" virando "e" e sem sujeira de arquivo. */
function limparNomeFalado(valor, artista) {
  let texto = String(valor || "")
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s*&\s*/g, " e ")
    .replace(/\s+/g, " ").trim();
  /* Parênteses/colchetes costumam ser "(Ao Vivo)", "[Remaster]" etc. */
  texto = texto.replace(/\s*[\(\[][^\)\]]*[\)\]]/g, " ").replace(/\s+/g, " ").trim();
  const artistaNorm = normalizarPedido(artista || "");
  const lixo = /^(ao vivo|acustico|acústico|remaster(izado)?|versao.*|versão.*|cd\s*\d+|disco\s*\d+|faixa\s*\d+|track\s*\d+|\d+|official.*|oficial.*|audio.*|áudio.*|video.*|vídeo.*|lyrics?|letra)$/i;
  const partes = texto.split(/\s+-\s+/).map(p => p.trim()).filter(Boolean)
    .filter(p => !lixo.test(p))
    .filter(p => !artistaNorm || normalizarPedido(p) !== artistaNorm);
  texto = (partes.length ? partes.join(", ") : texto)
    .replace(/^\d{1,3}\s*[.\-–—]\s*/, "") /* número da faixa no começo */
    .replace(/\s*[,;:]+\s*$/, "")
    .replace(/\s+/g, " ").trim();
  return texto.slice(0, 90);
}
function textoAnuncioPedido(nome, item) {
  const ouvinte = nomeOuvinteAnuncio(nome);
  const artista = limparNomeFalado(item.artista || "");
  let tituloBruto = String(item.titulo || "").trim();
  if (!tituloBruto)
    tituloBruto = rotuloMusicaPedido(item)
      .replace(item.artista ? String(item.artista).trim() + " - " : "", "");
  const titulo = limparNomeFalado(tituloBruto, item.artista || "") || "pedida";
  /* Partes separadas por ponto e vírgula: medido na voz real em
     21/12/2026, vírgula embola (sem respiração), ponto abre ~1s de
     silêncio entre as frases (morto no ar) e ponto e vírgula dá a
     respiração certa de locutor (~0,3s). */
  return "A pedido do ouvinte " + ouvinte + "; " +
    "a música " + titulo + (artista ? ", de " + artista : "") + "; " +
    "vai tocar agora pra você, meu amigo ouvinte!";
}
function indiceMusicaNaFila(itensFila, escolhida) {
  const tituloAlvo = normalizarPedido(escolhida.titulo);
  const artistaAlvo = normalizarPedido(escolhida.artista);
  return (itensFila || []).findIndex(item => {
    if (!item || item.is_played) return false;
    const m = item.media || item.song || item;
    if (String(item.media_id || m.media_id || "") === String(escolhida.id)) return true;
    if (escolhida.uniqueId &&
        String(m.unique_id || item.unique_id || "") === String(escolhida.uniqueId)) return true;
    return !!(item.is_request && tituloAlvo &&
      normalizarPedido(m.title || m.titulo) === tituloAlvo &&
      (!artistaAlvo || normalizarPedido(m.artist || m.artista) === artistaAlvo));
  });
}
async function pedirMusicaAutomatico(pedidoBruto, nomeOuvinte, chavePessoaBruta) {
  const pedido = String(pedidoBruto || "").replace(/\s+/g, " ").trim().slice(0, 200);
  /* Chave da pessoa já resumida (hash) pelo server.js. Sem chave
     (chamada interna/teste), vale só o bloqueio da música. */
  const chavePessoa = String(chavePessoaBruta || "").trim().slice(0, 128);
  /* O nome anunciado também entra no bloqueio de 1 hora: nem a
     música nem o nome da pessoa repetem no ar, mesmo pedindo de
     outro aparelho/rede. Nome genérico ("ouvinte") não bloqueia. */
  const nomeAnunciado = nomeOuvinteAnuncio(nomeOuvinte);
  const chavesPessoa = [chavePessoa,
    nomeAnunciado !== "ouvinte"
      ? "nome:" + crypto.createHash("sha256")
          .update(normalizarPedido(nomeAnunciado)).digest("hex") : ""]
    .filter(Boolean);
  const limiteDePessoa = () => {
    for (const chave of chavesPessoa) {
      const limite = limitePessoaPedido(chave, Date.now());
      if (limite) return limite;
    }
    return null;
  };
  if (tokensPedido(pedido).length < 1)
    return { ok: false, encontrada: false, enfileirada: false,
      mensagem: "Escreve o nome do cantor e da música. Ex.: Ana Castela - Pipoco." };
  /* Mesma pessoa pedindo toda hora: barra antes de procurar/importar
     qualquer coisa, para não repetir nem a música nem o anúncio com
     o nome dela no ar. */
  const limitePessoa = limiteDePessoa();
  if (limitePessoa) {
    const minutos = minutosEsperaPedido(limitePessoa.aguardarMs);
    return { ok: true, encontrada: false, enfileirada: false,
      bloqueada: true, limitePessoa: true, aguardarMinutos: minutos,
      mensagem: limitePessoa.emAndamento
        ? "Calma aí! Já estou colocando seu pedido anterior na fila. " +
          "Espera ele tocar e pede outra daqui a " + textoMinutosPedido(minutos) + "."
        : "Calma aí! Você já pediu uma música há pouco. Pra não ficar " +
          "repetindo, pede outra daqui a " + textoMinutosPedido(minutos) + "." };
  }
  let itens = await carregarBibliotecaPedidos();
  let escolha = escolherMusicaPedido(pedido, itens);
  if (!escolha.escolhida &&
      Date.now() - ultimaRecargaForcadaPedidos > 60000 &&
      !(cacheBibliotecaPedidos.quando &&
        Date.now() - cacheBibliotecaPedidos.quando < 90000)) {
    ultimaRecargaForcadaPedidos = Date.now();
    /* Nao achou na lista guardada: pode ser musica recem-enviada
       (pasta nova do Alex) que entrou depois do cache. Recarrega a
       biblioteca fresca do servidor e procura de novo antes de
       dizer que nao tem ou buscar fora. */
    try {
      itens = await carregarBibliotecaPedidos(true);
      escolha = escolherMusicaPedido(pedido, itens);
    } catch (e) {
      logPainel("Pedido automático: recarga fresca da biblioteca falhou: " + e.message);
    }
  }
  let escolhida = escolha.escolhida;
  const sugestoes = escolha.sugestoes;
  if (!escolhida && escolha.motivo === "ambiguo") {
    /* Mais de uma música casa com o pedido: tocar qualquer uma seria
       tocar a errada. Pede o cantor, mostrando o que achou. */
    return { ok: true, encontrada: false, enfileirada: false, sugestoes,
      mensagem: "Achei mais de uma música parecida com esse pedido" +
        (sugestoes.length ? " (" + sugestoes.join("; ") + ")" : "") +
        ". Escreve o cantor e a música, ex.: Ana Castela - Pipoco, " +
        "que eu coloco a certa pra tocar." };
  }
  if (!escolhida) {
    /* Não está na biblioteca: busca fora e importa só áudio com
       licença de baixar/reusar, com cantor e título certos. */
    try {
      escolhida = await buscarEImportarMusicaExterna(pedido, escolha.analise, itens);
    } catch (e) {
      logPainel("Pedido automático: busca externa não trouxe \"" + pedido +
        "\": " + e.message);
    }
  }
  if (!escolhida) {
    return { ok: true, encontrada: false, enfileirada: false, sugestoes,
      mensagem: "Não achei essa música na biblioteca da rádio nem fora dela " +
        "com licença para tocar. Seu pedido ficou anotado pro Alex. " +
        "Confere o nome do cantor e da música e tenta de novo." };
  }
  const rotulo = rotuloMusicaPedido(escolhida);
  const chavesMusica = chavesMusicaPedido(escolhida);
  const respostaJaNaFila = () => ({ ok: true, encontrada: true,
    enfileirada: true, jaNaFila: true, musica: rotulo,
    mensagem: "🎵 " + rotulo + " já está na fila da rádio. Fique ligado!" });
  const respostaMusicaBloqueada = registro => {
    const minutos = registro
      ? minutosEsperaPedido(Number(registro.quando) +
          BLOQUEIO_MUSICA_PEDIDO_MS - Date.now())
      : 1;
    return { ok: true, encontrada: true, enfileirada: false,
      bloqueada: true, aguardarMinutos: minutos, musica: rotulo,
      mensagem: "🎵 " + rotulo + " já foi pedida há pouco. Pra não ficar " +
        "repetindo a mesma música, ela só pode ser pedida de novo daqui a " +
        textoMinutosPedido(minutos) + ". Pede outra música!" };
  };
  /* Mesma música pedida de novo dentro de 1 hora: não enfileira e não
     anuncia de novo. Se ela ainda estiver na fila, avisa isso. */
  let registroBloqueio = registroBloqueioMusica(escolhida, Date.now());
  if (registroBloqueio ||
      chavesMusica.some(chave => musicasPedidoEmAndamento.has(chave))) {
    try {
      const filaAtual = itensDaFila(await azura("GET", S + "/queue"));
      if (indiceMusicaNaFila(filaAtual, escolhida) >= 0)
        return respostaJaNaFila();
    } catch {}
    return respostaMusicaBloqueada(registroBloqueio);
  }
  /* Se a música já está pedida na fila do servidor (ex.: pediu antes
     deste bloqueio existir), avisa que já está na fila em vez de
     anunciar de novo, e já registra o bloqueio de 1 hora. */
  try {
    const filaAtual = itensDaFila(await azura("GET", S + "/queue"));
    if (indiceMusicaNaFila(filaAtual, escolhida) >= 0) {
      registrarBloqueioMusica(escolhida, Date.now());
      return respostaJaNaFila();
    }
  } catch {}
  /* Já tocando agora ou já sendo a próxima pela programação normal:
     não enfileira de novo (repetiria logo em seguida) e já registra
     o bloqueio de 1 hora da música. */
  const tocandoOuSeguinte = await musicaTocandoOuSeguinte(escolhida)
    .catch(() => null);
  if (tocandoOuSeguinte) {
    registrarBloqueioMusica(escolhida, Date.now());
    return { ok: true, encontrada: true, enfileirada: true, jaNaFila: true,
      musica: rotulo,
      mensagem: "🎵 " + rotulo + (tocandoOuSeguinte === "tocando"
        ? " já está tocando agora na rádio. Fique ligado!"
        : " já é a próxima da fila da rádio. Fique ligado!") };
  }
  /* Reserva a música e a pessoa SEM espera entre conferir e reservar:
     dois pedidos ao mesmo tempo (o Júnior clicando várias vezes) não
     entram duplicados nem repetem o anúncio com o nome. */
  registroBloqueio = registroBloqueioMusica(escolhida, Date.now());
  if (registroBloqueio ||
      chavesMusica.some(chave => musicasPedidoEmAndamento.has(chave)))
    return respostaMusicaBloqueada(registroBloqueio);
  const limitePessoaAgora = limiteDePessoa();
  if (limitePessoaAgora) {
    const minutos = minutosEsperaPedido(limitePessoaAgora.aguardarMs);
    return { ok: true, encontrada: true, enfileirada: false,
      bloqueada: true, limitePessoa: true, aguardarMinutos: minutos,
      musica: rotulo,
      mensagem: "Calma aí! Você já pediu uma música há pouco. Pra não ficar " +
        "repetindo, pede outra daqui a " + textoMinutosPedido(minutos) + "." };
  }
  const quandoPedido = Date.now();
  for (const chave of chavesMusica) musicasPedidoEmAndamento.add(chave);
  for (const chave of chavesPessoa) pessoasPedidoEmAndamento.add(chave);
  const anuncio = textoAnuncioPedido(nomeOuvinte, escolhida);
  let anuncioEnfileirado = false;
  let anuncioMedia = null;
  let musicaEnfileirada = false;
  let jaNaFilaServidor = false;
  try {
    /* Libera a música para pedido antes de enfileirar: playlist própria
       de pedidos + playlists dela (inclusive agendada da grade). */
    await liberarMusicaParaPedido(escolhida);
    /* Anúncio primeiro, música logo depois: os dois entram na mesma
       fila, então o locutor anuncia e a pedida toca em seguida. Se a
       voz falhar, a música entra mesmo assim — pedido não se perde. */
    try {
      /* Voz do anúncio mais devagar e um pouco mais alta, com
         silêncio acrescentado no fim do arquivo (além do silêncio
         natural da voz, ~1s): fala clara, inteira, e a música só
         entra depois da pausa (21/12/2026). */
      const preparado = await dispararTextoFalado(anuncio, { enfileirar: false,
        voz: { rate: "-12%", volume: "+10%", pausaFinalMs: 900 } });
      anuncioMedia = { id: preparado.arquivoId, uniqueId: preparado.uniqueId };
      await enfileirarMedia(anuncioMedia);
      anuncioEnfileirado = true;
    } catch (e) {
      logPainel("Anúncio do pedido não entrou (" + e.message +
        "); a música vai tocar sem anúncio desta vez.");
    }
    let resultadoFila;
    try {
      resultadoFila = await enfileirarMedia(escolhida);
    } catch (e) {
      resultadoFila = await enfileirarMedia(escolhida); /* uma nova tentativa */
    }
    musicaEnfileirada = true;
    if (resultadoFila && resultadoFila.jaNaFila) jaNaFilaServidor = true;
    /* A música já estava pedida: o anúncio que acabamos de colocar
       repetiria o nome — tira ele da fila. Se não der para tirar
       (já enviado ao AutoDJ), ele anuncia uma vez só, colado nela. */
    if (jaNaFilaServidor && anuncioEnfileirado &&
        await removerAnuncioDaFila(anuncioMedia))
      anuncioEnfileirado = false;
    await limparFilaParaPedido(escolhida, false,
      anuncioEnfileirado ? anuncioMedia : null);
    /* Entrou na fila: a partir daqui a música fica bloqueada por
       1 hora e a pessoa (e o nome anunciado) só pede outra depois
       de 1 hora. Se a música já estava na fila e o anúncio saiu, o
       nome não foi ao ar e a pessoa não gasta a vez dela. */
    registrarBloqueioMusica(escolhida, quandoPedido);
    if (!jaNaFilaServidor || anuncioEnfileirado)
      for (const chave of chavesPessoa) registrarPedidoPessoa(chave, quandoPedido);
  } catch (e) {
    /* A música não entrou: tira o anúncio da fila para o nome do
       ouvinte não falar sozinho sem a música tocar depois. */
    if (anuncioEnfileirado && !musicaEnfileirada)
      await removerAnuncioDaFila(anuncioMedia);
    /* Não entrou: não bloqueia a música nem gasta a vez da pessoa. */
    /* Tocou há pouco (a música ou o cantor): resposta clara para o
       ouvinte, nunca o erro genérico de "fila não respondeu". */
    if (/played too recently|recently played/i.test(e.message || "")) {
      logPainel("Pedido automático recusado por tocar há pouco: " + rotulo + ".");
      return { ok: true, encontrada: true, enfileirada: false, musica: rotulo,
        mensagem: "🎵 " + rotulo + " tocou há pouco na rádio. " +
          "Espera um pouquinho e pede de novo, ou pede outra música!" };
    }
    logPainel("Pedido automático falhou para " + rotulo + ": " + e.message);
    throw e;
  } finally {
    for (const chave of chavesMusica) musicasPedidoEmAndamento.delete(chave);
    for (const chave of chavesPessoa) pessoasPedidoEmAndamento.delete(chave);
  }
  let posicaoFila = null;
  try {
    /* Dá um instante para o AutoDJ remontar a fila já com o pedido. */
    await new Promise(r => setTimeout(r, 1500));
    /* Na remontagem pode ter entrado uma cópia comum da mesma música
       (era a repetição de 21/12/2026): tira só as cópias, sem mexer
       no resto da fila. */
    await limparFilaParaPedido(escolhida, true,
      anuncioEnfileirado ? anuncioMedia : null);
    const itensFila = itensDaFila(await azura("GET", S + "/queue"))
      .filter(item => item && !item.is_played);
    const indice = indiceMusicaNaFila(itensFila, escolhida);
    if (indice >= 0) posicaoFila = indice + 1;
  } catch {}
  logPainel("Pedido automático enfileirado: " + rotulo + ".");
  if (jaNaFilaServidor) {
    return { ok: true, encontrada: true, enfileirada: true, jaNaFila: true,
      musica: rotulo, anuncio: anuncioEnfileirado ? anuncio : "", posicaoFila,
      mensagem: "🎵 " + rotulo + " já está na fila da rádio. Fique ligado!" };
  }
  return { ok: true, encontrada: true, enfileirada: true, musica: rotulo,
    externa: !!escolhida.externa,
    anuncio: anuncioEnfileirado ? anuncio : "", posicaoFila,
    mensagem: "🎵 Pedido feito! " +
      (escolhida.externa
        ? "Ela não estava na biblioteca, busquei fora e trouxe pra rádio: "
        : "") + rotulo +
      " entrou na fila, na frente das próximas. Assim que terminar a música atual" +
      (posicaoFila && posicaoFila > 2 ? " e a que já estava enfileirada" : "") +
      ", o locutor anuncia seu nome e ela toca. Fique ligado na Radiooliveira2015!" };
}

/* ---------- hora certa e vinhetas ----------
   A hora certa são 24 playlists "Hora Certa 00h".."Hora Certa 23h".
   As novas são once_per_x_songs (fala a cada X músicas, cada uma só na
   sua hora); as antigas once_per_hour (virada da hora) podem duplicar.
   A playlist "Vinhetas" também é once_per_x_songs. */
/* Vozes da hora certa/vinhetas: amostras reais em painel/vozes/.
   "escolhida" é o que o Alex salvou no painel; "aplicada" é a que está
   de verdade nos arquivos do servidor. Trocar no ar = gerar os arquivos
   da voz escolhida (hora com minutos + vinhetas), subir na pasta/
   playlist do servidor e ligar o vigia de minutos — até lá a tela
   mostra a troca como pendente, nunca finge que já trocou. */
const VOZES_HORA_CERTA = [
  { id: "atual", nome: "Voz atual da rádio", sexo: "atual", descricao: "A que já fala no seu servidor", amostra: null },
  { id: "voz1", nome: "Mulher 1", sexo: "mulher", descricao: "Aguda e brilhante, bem chamativa", amostra: "/painel/vozes/voz1-hora.mp3" },
  { id: "voz2", nome: "Mulher 2", sexo: "mulher", descricao: "Animada e entusiasmada", amostra: "/painel/vozes/voz2-hora.mp3" },
  { id: "voz3", nome: "Mulher 3", sexo: "mulher", descricao: "Calorosa e acolhedora", amostra: "/painel/vozes/voz3-hora.mp3" },
  { id: "voz-homem1", nome: "Homem 1", sexo: "homem", descricao: "Voz de locutor, ressonante", amostra: "/painel/vozes/voz-homem1-hora.mp3" },
  { id: "voz-homem2", nome: "Homem 2", sexo: "homem", descricao: "Grave e quente", amostra: "/painel/vozes/voz-homem2-hora.mp3" },
  { id: "voz-homem3", nome: "Homem 3", sexo: "homem", descricao: "Amigável e animada", amostra: "/painel/vozes/voz-homem3-hora.mp3" }
];
function resumoVozHoraCerta(dados) {
  const v = (dados || lerStreaming()).horaCertaVoz || {};
  const valida = id => VOZES_HORA_CERTA.some(x => x.id === id) ? id : "atual";
  const escolhida = valida(v.escolhida), aplicada = valida(v.aplicada);
  return { vozes: VOZES_HORA_CERTA, escolhida, aplicada,
    pendente: escolhida !== aplicada, atualizadoEm: v.atualizadoEm || null };
}
const RE_HORA_CERTA = /^hora certa (\d{2})h$/i;
const RE_VINHETAS = /^vinhetas$/i;
/* Campos editáveis da playlist (formulário/API do servidor). Ao atualizar,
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
function normalizarAgenda(itens) {
  const normalizados = (Array.isArray(itens) ? itens : []).map(i => ({
    start_time: Number(i.start_time) || 0,
    end_time: Number(i.end_time) || 0,
    start_date: i.start_date || null,
    end_date: i.end_date || null,
    /* Servidor usa 0=domingo..6=sábado; 7 vira 0 (domingo sumia). */
    days: [...new Set((i.days || []).map(d => Number(d) === 7 ? 0 : Number(d))
      .filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a,b) => a-b),
    loop_once: !!i.loop_once
  }));
  /* Remove duplicados exatos e itens cujos dias já estão cobertos por
     outro item igual (ex.: Pagode dom 16–18 duplicando sáb+dom 16–18). */
  return normalizados.filter((item, idx) => !normalizados.some((outro, j) =>
    j !== idx &&
    outro.start_time === item.start_time && outro.end_time === item.end_time &&
    outro.start_date === item.start_date && outro.end_date === item.end_date &&
    outro.loop_once === item.loop_once &&
    item.days.every(d => outro.days.includes(d)) &&
    (outro.days.length > item.days.length || j < idx)));
}
async function atualizarPlaylist(id, mudancas) {
  const atual = await azura("GET", S + "/playlist/" + id);
  const corpo = {};
  for (const campo of CAMPOS_PLAYLIST)
    if (atual && atual[campo] !== undefined) corpo[campo] = atual[campo];
  Object.assign(corpo, mudancas);
  if (corpo.schedule_items !== undefined)
    corpo.schedule_items = normalizarAgenda(corpo.schedule_items);
  return azura("PUT", S + "/playlist/" + id, corpo);
}

/* ---------- embaralhar as músicas (pedido do Alex em 18/12/2026) ----------
   "Bota embaralhada pra não ficar repetindo todos os dias... não
   começar sempre na mesma música". Como garante:
   1) toda playlist de MÚSICA fica com order="shuffle" no servidor:
      o AutoDJ monta uma fila embaralhada e toca TODAS as músicas uma
      vez antes de repetir qualquer uma (diferente de "random", que
      pode repetir a mesma em pouco tempo, e de "sequential", que
      sempre começa na mesma). avoid_duplicates ligado também.
   2) todo dia às 04:30 (America/Sao_Paulo, antes da grade das 04:45)
      o painel reembaralha (POST /playlist/{id}/reshuffle) todas as
      playlists de música: a ordem de hoje é outra, nunca a de ontem.
      Na primeira vez (ou se o painel reiniciar num dia ainda não
      embaralhado) roda na hora. O dia fica gravado em streaming.json
      pra não reembaralhar de novo a cada reinício no mesmo dia.
   3) botão "Embaralhar músicas" na tela Playlists força na hora.
   NÃO embaralha vinhetas, hora certa, disparos nem comerciais:
   só playlist type="default" de músicas, sem is_jingle. Grade,
   horários e agendamento são preservados (atualizarPlaylist devolve
   todos os campos como estão, mudando só order/avoid_duplicates).
   Nada é apagado. Se a API falhar, registra e tenta no próximo ciclo. */
const RE_NAO_EMBARALHAR = /^(vinhetas|hora certa.*|disparos de texto|comerciais?|spots?|jingles?)$/i;
function ehPlaylistMusica(pl) {
  if (!pl || !pl.id) return false;
  const nome = String(pl.name || "").trim();
  if (!nome || RE_NAO_EMBARALHAR.test(nome)) return false;
  if (pl.is_jingle) return false;
  if (pl.type && pl.type !== "default") return false;
  if (pl.source && pl.source !== "songs") return false;
  return true;
}
let embaralhando = false;
async function embaralharPlaylistsMusica(origem) {
  if (!AZURA_KEY || embaralhando) return null;
  embaralhando = true;
  const resumo = { origem: origem || "automatico", embaralhadas: [],
    ajustadas: [], ignoradas: [], falhas: [] };
  try {
    const lista = await listarPlaylists();
    for (const pl of lista) {
      if (!ehPlaylistMusica(pl)) { resumo.ignoradas.push(pl.name || pl.id); continue; }
      try {
        if (pl.order !== "shuffle" || pl.avoid_duplicates !== true) {
          await atualizarPlaylist(pl.id, { order: "shuffle", avoid_duplicates: true });
          resumo.ajustadas.push(pl.name);
        }
        try { await azura("PUT", S + "/playlist/" + pl.id + "/reshuffle"); }
        catch { await azura("POST", S + "/playlist/" + pl.id + "/reshuffle"); }
        resumo.embaralhadas.push(pl.name);
      } catch (e) {
        resumo.falhas.push((pl.name || pl.id) + ": " + e.message);
      }
    }
    const dados = lerStreaming();
    dados.embaralhamento = { ultimoDia: diaSaoPaulo(), ultimoEm: new Date().toISOString(),
      playlists: resumo.embaralhadas, falhas: resumo.falhas };
    salvarStreaming(dados);
    logPainel("Músicas embaralhadas (" + resumo.origem + "): " +
      (resumo.embaralhadas.join(", ") || "nenhuma") +
      (resumo.ajustadas.length ? " · ordem ajustada para embaralhada em: " + resumo.ajustadas.join(", ") : "") +
      (resumo.falhas.length ? " · falhas: " + resumo.falhas.join("; ") : "") + ".");
    return resumo;
  } catch (e) {
    logPainel("Embaralhar músicas falhou: " + e.message + " — tento de novo no próximo ciclo.");
    resumo.falhas.push(e.message);
    return resumo;
  } finally { embaralhando = false; }
}
function diaSaoPaulo(quando) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(quando || new Date());
}
function horaSaoPaulo(quando) {
  const partes = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo",
    hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(quando || new Date());
  const pega = t => Number((partes.find(p => p.type === t) || {}).value || 0);
  return pega("hour") * 60 + pega("minute");
}
async function embaralharSePreciso() {
  if (!AZURA_KEY) return;
  const ultimoDia = (lerStreaming().embaralhamento || {}).ultimoDia;
  const hoje = diaSaoPaulo();
  if (ultimoDia === hoje) return;
  /* Dia novo: embaralha às 04:30, antes da grade das 04:45. Se o
     painel só subiu depois disso (ou nunca embaralhou), roda já. */
  if (!ultimoDia || horaSaoPaulo() >= 4 * 60 + 30)
    await embaralharPlaylistsMusica("automatico do dia");
}
setTimeout(() => { embaralharSePreciso().catch(() => {}); }, 5000).unref();
setInterval(() => { embaralharSePreciso().catch(() => {}); }, 10 * 60 * 1000).unref();

/* ---------- transição sem montar uma música na outra ----------
   Pedido do Alex 18/12/2026 17:10: "na hora que foi trocar de música
   trocou uma em cima da outra montada... tem que parar um pouquinho,
   esperar pra pular pra outra. Não montar uma música na outra."
   Causa: crossfade do AutoDJ ligado (padrão do servidor: normal,
   ~2s, a seguinte começa ~3s antes do fim — conferido no histórico
   público 18/12: 16:57:46+189s -> seguinte 17:00:53; 17:03:22+182s
   -> 17:06:21). Correção: backend_config.crossfade_type="none" e
   crossfade=0 no perfil da estação. Com isso o servidor anota
   liq_cross_duration=0 em cada faixa (sobrepõe fade_overlap de
   arquivo) e a música toca até o fim; a pausa curta é o silêncio
   natural do fim/início dos arquivos — o servidor não tem ajuste de
   "pausa entre músicas" e não inventamos silêncio artificial.
   Hora certa/vinheta ganham junto: a fala não é mais cortada pela
   música seguinte entrando por cima. Se mudar algo e o servidor
   pedir reinício, reinicia SÓ o AutoDJ uma vez (corte breve) pra
   valer na hora; se já estiver desligado, não mexe em nada.
   Roda na subida do painel, de 6 em 6h (garantia) e pelo botão
   "Não montar música" na tela Playlists.
   REFORÇO 18/12/2026 17:41 (Alex: "entrou a vinheta, cortou a
   música, falou a vinheta, depois começou outra"): mesmo depois da
   correção acima publicada, o histórico público continuou mostrando
   a seguinte entrando 2-3s antes do fim em TODA troca (17:37:56
   +181s -> vinheta-longa-6 às 17:40:55; vinheta de 11,26s sem
   silêncio no fim -> música seguinte só 8s depois, montada nos
   últimos ~3s da fala; 17:41:03 +114s -> seguinte 112s depois).
   Ou seja: a mistura continuava ativa no Liquidsoap — ou a
   configuração não entrou no ar (perfil salvo sem reinício do
   AutoDJ), ou o AutoCue estava recalculando cue/overlay por cima.
   Por isso a versão 2 desta garantia: desliga também o AutoCue
   (enable_autocue, se o servidor tiver o campo), tira a opção
   "interrupt" da playlist Vinhetas se ela estiver lá (frequência
   de 5 músicas intocada), zera cue/fade gravados nos arquivos
   vinheta-longa-* e FORÇA um único reinício do AutoDJ na primeira
   vez que esta versão roda (marcador transicao.versao), mesmo que
   o perfil já diga "none/0" — é o reinício que faz o Liquidsoap
   reler a configuração sem mistura. Nas garantias seguintes, já
   desligado e com o marcador, não reinicia nem mexe em nada. */
/* VOLUME ESTÁVEL (18/12/2026 19:48, Alex: "o volume está com
   problema / fica mexendo sozinho" — no vídeo a barrinha que anda é
   o tempo do player do navegador, mas medindo o stream de verdade
   ele estava alto e estourando: amostra de 20s do Dance às ~19:50
   deu -8,8 LUFS integrados e pico verdadeiro +1,5 dBTP, ou seja,
   distorcendo no topo e bem acima do resto da grade; sertanejo
   antigo e vinheta/hora certa (gravadas em -13 LUFS) soam bem mais
   baixos ao lado disso — é essa diferença entre músicas que o Alex
   ouve como volume mexendo). Correção sem pumping: ReplayGain por
   faixa (ganho FIXO calculado por música, mira ~89 dB ≈ -14 LUFS,
   não sobe/desce dentro da música) e processamento dinâmico
   DESLIGADO (audio_processing_method="none"; nas versões antigas,
   nrj=false) — o normalize/compressor em tempo real é o que faz o
   volume "respirar" (pumping) e pode distorcer. ReplayGain só vale
   com AutoCue desligado (o servidor força replaygain=false se o
   AutoCue estiver ligado) e o campo certo é enable_auto_cue — a
   versão 2 conferia enable_autocue, nome que o servidor atual não
   usa, então o AutoCue podia continuar ligado sem a gente ver. */
const TRANSICAO_VERSAO = 5;
let ajustandoTransicao = false;
function lerTransicaoServidor(estacao) {
  const bc = estacao && estacao.backend_config && typeof estacao.backend_config === "object"
    ? estacao.backend_config : {};
  return { tipo: String(bc.crossfade_type || ""), segundos: Number(bc.crossfade) || 0,
    autocue: "enable_auto_cue" in bc ? !!bc.enable_auto_cue
      : ("enable_autocue" in bc ? !!bc.enable_autocue : null),
    replaygain: "enable_replaygain_metadata" in bc ? !!bc.enable_replaygain_metadata : null,
    alvo: "master_me_loudness_target" in bc ? Number(bc.master_me_loudness_target) : null,
    processamento: "audio_processing_method" in bc ? String(bc.audio_processing_method || "")
      : ("nrj" in bc ? (bc.nrj ? "nrj" : "none") : null),
    precisaReiniciar: !!estacao.needs_restart };
}
function volumeEstavelOk(t) {
  /* Versão 4 (18/12/2026 20:05, Alex: "ainda está mexendo sozinho"):
     medido no stream 20:05-20:10, sem processador o loudness curto
     oscilava de -24 a -15 LUFS DENTRO das músicas (verso baixo,
     refrão alto) e a vinheta (-12 LUFS) entrava ~5 dB acima da
     música (-17 LUFS) — ReplayGain sozinho só nivela faixa a faixa
     (e só nas que têm etiqueta), não segura a dinâmica interna.
     Rádio profissional usa processador de broadcast: o master_me do
     próprio servidor (AGC lento + compressor + limiter, alvo
     -12 LUFS (versão 5, 20:16: Alex ainda ouviu mexer; medido
     -14,5 LUFS/LRA 2,7 com alvo -14, curto -15,8..-13,5 —
     alvo -12 aperta o limiter e firma mais)) segura o volume firme sem pumping audível e sem
     estourar. Simulação na captura real: faixa de loudness caiu
     de 5,2 para 1,7 LU. Nas versões antigas sem master_me, o
     normalize do Liquidsoap (nrj) é o equivalente disponível. */
  return t.replaygain !== false && t.autocue !== true &&
    (t.processamento === null || t.processamento === "nrj" ||
     (t.processamento === "master_me" && t.alvo === -12));
}
/* Vinheta só entre músicas completas: sem "interrupt" na playlist
   (essa opção corta a música que está tocando) e sem cue/fade
   gravados nos arquivos vinheta-longa-* que façam a fala terminar
   antes ou a próxima música montar no fim dela. Só mexe em campo
   que já existe no arquivo; frequência, ordem e arquivos intactos,
   nada é apagado. Falha aqui não desfaz o crossfade desligado. */
async function garantirVinhetaSemCortar() {
  const resumo = { interruptRemovido: false, arquivosAjustados: 0, falhas: [] };
  try {
    const { vinhetas } = classificarPlaylists(await listarPlaylists());
    const opcoes = vinhetas && Array.isArray(vinhetas.backend_options)
      ? vinhetas.backend_options : [];
    if (vinhetas && opcoes.includes("interrupt")) {
      await atualizarPlaylist(vinhetas.id,
        { backend_options: opcoes.filter(o => o !== "interrupt") });
      resumo.interruptRemovido = true;
    }
  } catch (e) { resumo.falhas.push("playlist Vinhetas: " + e.message); }
  try {
    const arquivos = (await listarArquivosPasta("vinhetas-longas"))
      .filter(a => /^vinheta-longa-(nova-)?\d+\.mp3$/i.test(a.nome));
    for (const arq of arquivos) {
      try {
        const atual = await azura("GET", S + "/file/" + arq.id);
        const extra = atual && atual.extra_metadata &&
          typeof atual.extra_metadata === "object" ? atual.extra_metadata : null;
        if (!extra) continue;
        const novo = Object.assign({}, extra);
        let mudou = false;
        for (const campo of ["cue_in", "fade_in", "fade_out", "fade_overlap"])
          if (campo in novo && Number(novo[campo])) { novo[campo] = 0; mudou = true; }
        for (const campo of ["cue_out", "cross_start_next"])
          if (campo in novo && novo[campo] !== null && novo[campo] !== undefined) {
            novo[campo] = null; mudou = true;
          }
        if (mudou) {
          await azura("PUT", S + "/file/" + arq.id, { extra_metadata: novo });
          resumo.arquivosAjustados++;
        }
      } catch (e) { resumo.falhas.push(arq.nome + ": " + e.message); }
    }
  } catch (e) { resumo.falhas.push("arquivos da vinheta: " + e.message); }
  return resumo;
}
async function garantirTransicaoSemMontar(origem) {
  if (!AZURA_KEY || ajustandoTransicao) return null;
  ajustandoTransicao = true;
  const dados = lerStreaming();
  try {
    const { estacao } = await lerPerfilEstacao();
    const antes = lerTransicaoServidor(estacao);
    /* Primeira vez desta versão: aplica e reinicia mesmo se o perfil
       já disser desligado — em 18/12 17:41 o perfil podia dizer
       "none" e a mistura seguir no ar por falta de reinício. */
    const forcar = !dados.transicao || dados.transicao.versao !== TRANSICAO_VERSAO;
    let depois = antes, reiniciado = false;
    if (forcar || antes.tipo !== "none" || antes.segundos !== 0 || antes.autocue === true ||
        !volumeEstavelOk(antes)) {
      const conferido = await atualizarPerfilEstacao(e => {
        if (!e.backend_config || typeof e.backend_config !== "object") e.backend_config = {};
        e.backend_config.crossfade_type = "none";
        e.backend_config.crossfade = 0;
        /* AutoCue desligado nos dois nomes (atual e antigo): sem isso
           ele recalcula cue/overlay E o servidor desliga o ReplayGain. */
        if ("enable_auto_cue" in e.backend_config) e.backend_config.enable_auto_cue = false;
        if ("enable_autocue" in e.backend_config) e.backend_config.enable_autocue = false;
        /* Volume firme de rádio profissional: ReplayGain nivela
           faixa a faixa e o master_me (AGC lento + compressor +
           limiter, alvo -14 LUFS, também no ao vivo) segura a
           dinâmica dentro da música e iguala música/vinheta/hora
           certa, sem estourar. Sem o campo novo (servidor antigo),
           liga o normalize do Liquidsoap. */
        if ("enable_replaygain_metadata" in e.backend_config)
          e.backend_config.enable_replaygain_metadata = true;
        if ("audio_processing_method" in e.backend_config) {
          e.backend_config.audio_processing_method = "master_me";
          e.backend_config.master_me_loudness_target = -12;
          e.backend_config.post_processing_include_live = true;
        } else if ("nrj" in e.backend_config) e.backend_config.nrj = true;
      });
      depois = lerTransicaoServidor(conferido.estacao);
      if (depois.tipo !== "none" || depois.segundos !== 0 || depois.autocue === true ||
          !volumeEstavelOk(depois))
        throw new Error("O servidor não confirmou mistura desligada e volume estável (ficou " +
          (depois.tipo || "?") + "/" + depois.segundos + "s" +
          (depois.autocue === true ? ", AutoCue ligado" : "") +
          (depois.replaygain === false ? ", ReplayGain desligado" : "") +
          (depois.processamento && depois.processamento !== "master_me" &&
           depois.processamento !== "nrj"
            ? ", processamento " + depois.processamento : "") + ").");
      /* Reinicia sempre que aplicamos: é o reinício que faz o
         Liquidsoap reler a configuração. Corte breve, uma vez. */
      await azura("POST", S + "/backend/restart");
      reiniciado = true;
      depois.precisaReiniciar = false;
      logPainel("Transição sem montar música aplicada (" + (origem || "automatico") +
        "): crossfade " + (antes.tipo || "?") + "/" + antes.segundos +
        "s -> desligado/0s" + (antes.autocue === true ? ", AutoCue desligado" : "") +
        ", volume firme (ReplayGain + processador master_me -12 LUFS)" +
        ", AutoDJ reiniciado uma vez pra valer.");
    }
    const vinheta = await garantirVinhetaSemCortar();
    if (vinheta.interruptRemovido || vinheta.arquivosAjustados || vinheta.falhas.length)
      logPainel("Vinheta sem cortar música: " +
        (vinheta.interruptRemovido ? "opção de interromper removida da playlist Vinhetas; " : "") +
        vinheta.arquivosAjustados + " arquivo(s) de vinheta com cue/fade zerados" +
        (vinheta.falhas.length ? "; falhas: " + vinheta.falhas.join("; ") : "") + ".");
    dados.transicao = { semMontar: true, aplicado: true, versao: TRANSICAO_VERSAO,
      antes, depois, vinheta,
      precisaReiniciar: !!depois.precisaReiniciar, reiniciado,
      erro: null, atualizadoEm: new Date().toISOString() };
    salvarStreaming(dados);
    return dados.transicao;
  } catch (e) {
    dados.transicao = Object.assign({}, dados.transicao, { aplicado: false,
      erro: e.message, atualizadoEm: new Date().toISOString() });
    salvarStreaming(dados);
    logPainel("Transição sem montar música falhou: " + e.message + " — tento de novo no próximo ciclo.");
    return dados.transicao;
  } finally { ajustandoTransicao = false; }
}
setTimeout(() => { garantirTransicaoSemMontar("subida do painel").catch(() => {}); }, 7000).unref();
setInterval(() => { garantirTransicaoSemMontar("garantia").catch(() => {}); }, 6 * 60 * 60 * 1000).unref();

function lerFrequencia(b) {
  const frequencia = Number(b.frequencia);
  if (!Number.isInteger(frequencia) || frequencia < 1 || frequencia > 100) return null;
  return frequencia;
}

/* ---------- vigia da hora certa com minutos ----------
   Arquivo gravado não sabe o minuto, então quem fala a hora certa com
   minutos é o painel: ele vigia o tocando-agora, conta as músicas
   (ignora vinheta/hora/comercial) e a cada X músicas coloca na fila
   (pedido POST /request/{unique_id}) o arquivo
   hora-certa-minutos/hora-HH-MM.mp3 do minuto em que ele vai tocar —
   calculado pelo tempo que falta da música atual. Os arquivos ficam
   na playlist "Hora Certa Minutos" (nunca toca sozinha). Se a playlist
   ainda não existir no servidor, o vigia fica desligado e a tela avisa
   o passo que falta — nunca finge que está falando. Se o vigia cair,
   a rádio segue normal, só não fala a hora. */
const RE_HORA_MINUTOS = /^hora certa minutos$/i;
const PASTA_HORA_MINUTOS = "hora-certa-minutos";
const vigia = { ultimaMusica: null, contadas: 0, idsHora: null, idsQuando: 0, rodando: false,
  desdeVinheta: null, /* músicas desde a última vinheta (null = ainda não viu uma) */
  ultimoDisparo: null, _persistido: null };
/* A contagem do vigia fica no volume (DATA_DIR/vigia-hora.json): cada
   publicação/redeploy reinicia o painel e, com a contagem só na
   memória, ela voltava a zero — publicando várias vezes seguidas, as
   12 músicas nunca fechavam e a hora certa não falava (Alex notou em
   19/12/2026: "até agora eu não vi falar horas na rádio"). Guardamos
   contadas + última música vista + desdeVinheta + último disparo;
   no restart a contagem continua de onde parou, sem contar de novo a
   música que já estava tocando. A frequência (12) e o ligado/desligado
   continuam em streaming.json, como antes. */
const VIGIA_HORA_FILE = path.join(DATA_DIR, "vigia-hora.json");
function estadoVigiaTexto() {
  return JSON.stringify({ contadas: vigia.contadas, ultimaMusica: vigia.ultimaMusica,
    desdeVinheta: vigia.desdeVinheta, ultimoDisparo: vigia.ultimoDisparo });
}
function salvarVigiaHora() {
  try {
    const texto = estadoVigiaTexto();
    if (texto === vigia._persistido) return; /* nada mudou: não escreve */
    const estado = JSON.parse(texto);
    estado.atualizadoEm = new Date().toISOString();
    const tmp = VIGIA_HORA_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(estado, null, 2));
    fs.renameSync(tmp, VIGIA_HORA_FILE);
    vigia._persistido = texto;
  } catch (e) { logPainel("Não consegui guardar a contagem da hora certa: " + e.message); }
}
try {
  const salvo = JSON.parse(fs.readFileSync(VIGIA_HORA_FILE, "utf8"));
  if (Number.isFinite(Number(salvo.contadas)))
    vigia.contadas = Math.min(1000, Math.max(0, Math.floor(Number(salvo.contadas))));
  if (typeof salvo.ultimaMusica === "string" && salvo.ultimaMusica)
    vigia.ultimaMusica = salvo.ultimaMusica;
  if (salvo.desdeVinheta !== null && Number.isFinite(Number(salvo.desdeVinheta)))
    vigia.desdeVinheta = Math.min(1000, Math.max(0, Math.floor(Number(salvo.desdeVinheta))));
  if (salvo.ultimoDisparo && typeof salvo.ultimoDisparo === "object")
    vigia.ultimoDisparo = salvo.ultimoDisparo;
} catch { /* primeira vez ou arquivo ilegível: começa do zero, como antes */ }
vigia._persistido = estadoVigiaTexto();
function ehJingle(np) {
  const s = (np && np.song) || {};
  const texto = ((s.title || "") + " " + (s.artist || "") + " " + (np.playlist || "")).toLowerCase();
  return /vinheta|hora certa|comercial|\bspot\b|jingle/.test(texto);
}
function minutoAlvo(np, agoraMs) {
  const falta = Math.max(0, (Number(np.duration) || 0) - (Number(np.elapsed) || 0));
  return minutoDoInstante((agoraMs || Date.now()) + falta * 1000, falta);
}
function minutoDoInstante(quandoMs, faltaSeg) {
  const partes = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo",
    hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(quandoMs));
  const pega = t => (partes.find(p => p.type === t) || {}).value || "00";
  return { hora: pega("hour") === "24" ? "00" : pega("hour"), minuto: pega("minute"),
    faltaSeg: Math.round(faltaSeg || 0), quandoMs };
}
/* O AutoDJ monta a fila algumas músicas à frente (padrão: 3). Um pedido
   colocado agora só toca DEPOIS das músicas já enfileiradas — foi assim
   que em 17/12/2026 a hora certa falou "14h57" às 15h12: o minuto foi
   calculado só pelo fim da música atual. Aqui lemos a fila de verdade
   (GET /queue) e o minuto alvo é o fim da última música enfileirada.
   Se a fila não vier, caímos para música atual + próxima conhecida. */
async function fimDaFila(np, d) {
  const agora = Date.now();
  const faltaAtual = Math.max(0, (Number(np && np.duration) || 0) - (Number(np && np.elapsed) || 0));
  /* Crossfade DESLIGADO (pedido do Alex 18/12/2026: uma música não
     pode montar em cima da outra): a seguinte entra no fim nominal,
     sem desconto. Antes, com crossfade, entrava ~3s antes (histórico
     18/12 15:45-17:06). cue_out do arquivo, se existir, continua
     mandando no fim real logo abaixo. */
  const SOBREPOSICAO_SEG = 0;
  let fimMs = agora + Math.max(0, faltaAtual - SOBREPOSICAO_SEG) * 1000;
  const proxima = d && d.playing_next;
  if (proxima && Number(proxima.duration) > 0)
    fimMs += Math.max(0, Number(proxima.duration) - SOBREPOSICAO_SEG) * 1000;
  let ultimoEhVinheta = !!(proxima && ehJingle(proxima));
  let musicasNaFila = proxima ? 1 : 0;
  let vinhetaNaFila = ultimoEhVinheta;
  /* músicas enfileiradas DEPOIS da última vinheta da fila (null = não
     há vinheta na fila): é isso que diz se a hora certa cairia colada
     numa vinheta que já está a caminho */
  let musicasAposVinheta = ultimoEhVinheta ? 0 : null;
  try {
    const fila = await azura("GET", S + "/queue");
    const itens = Array.isArray(fila) ? fila : (fila.rows || fila.items || fila.queue || []);
    let maiorFim = 0, ultimo = null;
    for (const item of itens) {
      if (!item || typeof item !== "object") continue;
      const dur = Number(item.duration || (item.song && item.song.duration) ||
        (item.media && item.media.duration)) || 0;
      const inicioBruto = Number(item.expected_play_time || item.timestamp_played ||
        item.played_at || item.cued_at || item.timestamp_cued) || 0;
      /* carimbos do servidor vêm em segundos; aceita ms também */
      const inicioMs = inicioBruto > 1e12 ? inicioBruto : inicioBruto * 1000;
      if (inicioMs > agora - 10 * 60 * 1000 && dur > 0) {
        /* cue_out do arquivo, se vier, manda no fim real */
        const cueOut = Number(item.cue_out || (item.media && item.media.cue_out)) || 0;
        const fim = inicioMs + (cueOut > 0 && cueOut <= dur ? cueOut
          : Math.max(0, dur - SOBREPOSICAO_SEG)) * 1000;
        if (fim > maiorFim) { maiorFim = fim; ultimo = item; }
      }
    }
    /* só aceita a fila se ela termina no futuro próximo (até 40 min) */
    if (maiorFim > agora && maiorFim < agora + 40 * 60 * 1000) {
      fimMs = maiorFim;
      const nomePlaylist = ultimo && (typeof ultimo.playlist === "string"
        ? ultimo.playlist : (ultimo.playlist && ultimo.playlist.name) || "");
      ultimoEhVinheta = ehJingle({ song: (ultimo && ultimo.song) || {}, playlist: nomePlaylist });
      /* quantas músicas de verdade a hora certa vai esperar na fila e,
         se já houver vinheta enfileirada, quantas músicas vêm depois
         dela (para a hora certa não colar nela). Itens com horário
         esperado no passado são resíduo da fila, não contam. */
      musicasNaFila = 0; vinhetaNaFila = false; musicasAposVinheta = null;
      const ordenados = [];
      for (const item of itens) {
        if (!item || typeof item !== "object") continue;
        const esperado = Number(item.expected_play_time) || 0;
        const inicioBruto = esperado || Number(item.timestamp_played ||
          item.played_at || item.cued_at || item.timestamp_cued) || 0;
        const inicioMs = inicioBruto > 1e12 ? inicioBruto : inicioBruto * 1000;
        if (esperado && inicioMs < agora - 60 * 1000) continue;
        if (!(inicioMs > agora - 10 * 60 * 1000)) continue;
        ordenados.push({ item, inicioMs });
      }
      ordenados.sort((a, b) => a.inicioMs - b.inicioMs);
      for (const { item } of ordenados) {
        const nome = typeof item.playlist === "string"
          ? item.playlist : (item.playlist && item.playlist.name) || "";
        if (ehJingle({ song: item.song || {}, playlist: nome })) {
          vinhetaNaFila = true; musicasAposVinheta = 0;
        } else {
          musicasNaFila++;
          if (musicasAposVinheta !== null) musicasAposVinheta++;
        }
      }
    }
  } catch (e) {
    logPainel("Não consegui ler a fila do AutoDJ para a hora certa: " + e.message);
  }
  return { fimMs, ultimoEhVinheta, musicasNaFila, vinhetaNaFila, musicasAposVinheta };
}
async function idsHoraMinutos() {
  if (vigia.idsHora && Date.now() - vigia.idsQuando < 10 * 60 * 1000) return vigia.idsHora;
  /* listarArquivosPasta segue a paginação se o servidor paginar —
     são 1.440 arquivos e o minuto certo pode estar na última página. */
  const itens = await listarArquivosPasta(PASTA_HORA_MINUTOS);
  const mapa = {};
  for (const i of itens) {
    const m = String(i.nome || "").toLowerCase().match(/hora-(\d{2})-(\d{2})\.mp3$/);
    if (m && i.id) mapa[m[1] + ":" + m[2]] = { id: i.id, uniqueId: i.uniqueId || null };
  }
  vigia.idsHora = mapa; vigia.idsQuando = Date.now();
  return mapa;
}
async function dispararHoraMinutos(np, d, fila) {
  const f = fila || await fimDaFila(np || {}, d);
  /* O minuto falado sai ~4s depois do início do arquivo (vinheta da
     rádio + hora): mira o minuto desse instante, não o do início —
     senão começando 15:53:58 ele falaria "cinquenta e três" já
     dentro dos 54. Conferido 18/12/2026: hora-15-53 entrou 15:53:28
     e o Alex ouviu os minutos cortados/errados com a música seguinte
     entrando 4s depois (15:53:32) por cima do fim da fala. */
  const alvo = minutoDoInstante(f.fimMs + 4000, (f.fimMs - Date.now()) / 1000);
  const ids = await idsHoraMinutos();
  const arquivo = ids[alvo.hora + ":" + alvo.minuto];
  if (!arquivo) throw new Error("Não achei o arquivo hora-" + alvo.hora + "-" + alvo.minuto +
    ".mp3 na pasta " + PASTA_HORA_MINUTOS + " do servidor. Suba a pasta hora-certa-minutos primeiro.");
  await enfileirarMedia(arquivo);
  return alvo;
}
async function playlistHoraMinutos() {
  const lista = await listarPlaylists();
  return lista.find(p => RE_HORA_MINUTOS.test(String(p.name || "").trim())) || null;
}

/* ---------- instalação da voz Homem 1 (botão no card) ----------
   O Alex sobe as pastas hora-certa-minutos/ (1.440 MP3) e
   vinhetas-homem1/ (4 MP3) pelo WinSCP e aperta um botão no painel:
   aqui criamos/garantimos a playlist "Hora Certa Minutos" e
   atribuímos todos os arquivos da pasta a ela, preservando as outras
   playlists de cada arquivo. Idempotente: rodar de novo não duplica
   playlist nem arquivo. As vinhetas novas NÃO entram na playlist
   "Vinhetas" aqui (misturaria voz antiga e nova); só contamos quantas
   foram encontradas — a troca é um passo separado com o Alex. */
const PASTA_VINHETAS_HOMEM1 = "vinhetas-homem1";
const CAMPOS_HORA_MINUTOS = {
  name: "Hora Certa Minutos",
  /* "custom" (avançada) nunca toca sozinha: quem dispara é o vigia.
     "once_per_x_songs" com 10000 faz o servidor tocar sozinho quando
     a playlist não tocou nas últimas 10.000 (repetição de 21/12/2026). */
  type: "custom",
  is_enabled: true,
  is_jingle: true,
  include_in_requests: true, /* o vigia pede o arquivo pela fila */
  include_in_on_demand: false,
  include_in_automation: false,
  avoid_duplicates: false
};
let instalandoHomem1 = false;
/* Se a playlist já existe, deixa ela no tipo que nunca toca sozinha
   sem esperar o botão de instalação (era o limite conhecido: hora
   certa repetindo sozinha). Não cria playlist nem atribui arquivo. */
async function garantirPlaylistHoraMinutos() {
  const playlist = await playlistHoraMinutos();
  if (!playlist) return null;
  let atual = playlist;
  if (playlistDiverge(atual, CAMPOS_HORA_MINUTOS))
    atual = await atualizarPlaylist(atual.id, CAMPOS_HORA_MINUTOS);
  const opcoesBackend = Array.isArray(atual.backend_options)
    ? atual.backend_options : [];
  if (opcoesBackend.includes("interrupt")) {
    try {
      atual = await atualizarPlaylist(atual.id,
        { backend_options: opcoesBackend.filter(o => o !== "interrupt") });
    } catch (e) {
      logPainel("Não consegui tirar o interrupt da Hora Certa Minutos: " + e.message);
    }
  }
  return atual;
}
/* Lista todos os arquivos de uma pasta do servidor. O formato atual da
   API devolve a lista inteira de uma vez; se um dia paginar (objeto com
   rows/files), seguimos as páginas até não vir arquivo novo — sem
   duplicar, porque guardamos por id. */
async function listarArquivosPasta(pasta) {
  const vistos = new Map();
  const subpastas = new Set();
  for (let pagina = 1; pagina <= 100; pagina++) {
    const d = await azura("GET", S + "/files/list?" +
      (pasta ? "currentDirectory=" + encodeURIComponent(pasta) + "&" : "") +
      "page=" + pagina);
    const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
    let novos = 0;
    for (const i of itens) {
      if (!i) continue;
      if (i.is_dir || i.type === "directory") {
        const sub = String(i.path || (i.media && i.media.path) || i.name || "")
          .replace(/^\/+|\/+$/g, "");
        if (sub) subpastas.add(sub);
        continue;
      }
      const m = i.media || i;
      const id = Number(m.id || i.id);
      if (!id || vistos.has(id)) continue;
      vistos.set(id, {
        id,
        uniqueId: m.unique_id || i.unique_id || null,
        nome: String(i.name || m.path || i.path || "").split("/").pop(),
        caminho: String(i.path || m.path || i.name || ""),
        titulo: m.title || "", artista: m.artist || "", album: m.album || "",
        duracao: Number(m.duration || m.length) || null,
        pasta: pasta || "",
        playlists: Array.isArray(m.playlists)
          ? m.playlists.map(x => Number(typeof x === "object" ? x.id : x)).filter(Boolean)
          : null /* sem a lista na resposta: buscamos o arquivo antes de atribuir */
      });
      novos++;
    }
    if (!itens.length || !novos || Array.isArray(d)) break;
    const totalPaginas = Number(d.totalPages || d.total_pages ||
      (d.pagination && d.pagination.total_pages));
    if (totalPaginas && pagina >= totalPaginas) break;
  }
  const arquivos = [...vistos.values()];
  arquivos.subpastas = [...subpastas];
  return arquivos;
}
/* Todas as pastas da biblioteca (raiz incluída), para varreduras que
   não podem deixar cópia esquecida fora das pastas conhecidas — foi
   assim que uma vinheta-1 antiga (voz de mulher) voltou ao ar em
   18/12/2026 mesmo depois de instalar as longas: ela morava numa
   pasta que o instalador não olhava. Se a lista de pastas falhar,
   devolvemos as conhecidas + raiz e marcamos incompleta, para quem
   chamou não prometer limpeza total sem ter varrido tudo. */
async function listarPastasBiblioteca() {
  const conhecidas = ["", PASTA_VINHETAS_HOMEM1, "vinhetas", "vinhetas-longas"];
  try {
    const d = await azura("GET", S + "/files/directories");
    const linhas = Array.isArray(d) ? d : (d.rows || d.directories || d.items || []);
    const pastas = new Set(conhecidas);
    for (const x of linhas) {
      const p = String(typeof x === "string" ? x : (x.path || x.name || ""))
        .replace(/^\/+|\/+$/g, "");
      pastas.add(p);
    }
    return { pastas: [...pastas], completa: true };
  } catch (e) {
    return { pastas: conhecidas, completa: false, erro: e.message };
  }
}
/* Criar pasta de verdade na biblioteca do servidor.
   O botão antigo só guardava o nome na tela ("preparar") e a pasta
   não existia até a primeira música entrar — o Alex tentou criar uma
   pasta para adicionar as músicas dele e não conseguiu. O servidor
   tem operação própria para isso: POST /files/mkdir com
   { currentDirectory, name }. Criamos nível por nível (vale
   "Sertanejo/Novas"), conferimos relendo a lista de pastas e só
   então dizemos que criou. Nome inválido é recusado aqui, sem
   mandar nada para o servidor. */
function normalizarCaminhoPastaNova(v) {
  const bruto = String(v === undefined || v === null ? "" : v)
    .replace(/[\u0000-\u001f\u007f]/g, "").replace(/\\/g, "/").trim();
  const invalido = msg => { const e = new Error(msg); e.status = 400; return e; };
  if (!bruto) throw invalido("Escreva o nome da pasta nova.");
  if (bruto.length > 200) throw invalido("O nome da pasta ficou muito longo. Use um nome mais curto.");
  const partes = bruto.split("/").map(x => x.replace(/\s+/g, " ").trim());
  if (partes.length > 6)
    throw invalido("Pasta dentro de pasta demais. Crie no máximo 6 níveis de uma vez.");
  for (const parte of partes) {
    if (!parte || parte === "." || parte === "..")
      throw invalido("Nome de pasta inválido. Escreva só o nome, sem ponto nem barra sobrando.");
    if (parte.length > 80)
      throw invalido("O nome \"" + parte.slice(0, 30) + "…\" ficou muito longo para uma pasta.");
    if (/[<>:"|?*]/.test(parte) || parte.startsWith(".") || parte.endsWith("."))
      throw invalido("O nome da pasta não pode ter < > : \" | ? * nem começar/terminar com ponto.");
  }
  const caminho = partes.join("/");
  return { caminho, pai: partes.slice(0, -1).join("/"), nome: partes[partes.length - 1], partes };
}
async function pastasDoServidor() {
  const d = await azura("GET", S + "/files/directories");
  const linhas = Array.isArray(d) ? d : (d.rows || d.directories || d.items || []);
  return linhas.map(x => String(typeof x === "string" ? x : (x.path || x.name || ""))
    .replace(/^\/+|\/+$/g, "")).filter(Boolean);
}
async function criarPastaBiblioteca(nomeBruto) {
  const alvo = normalizarCaminhoPastaNova(nomeBruto);
  const existentes = await pastasDoServidor();
  const jaTem = existentes.find(p => p.toLowerCase() === alvo.caminho.toLowerCase());
  if (jaTem)
    return { caminho: jaTem, nome: jaTem.split("/").pop(), jaExistia: true };
  const conhecidos = new Set(existentes.map(p => p.toLowerCase()));
  let pai = "";
  for (const parte of alvo.partes) {
    const caminho = pai ? pai + "/" + parte : parte;
    if (!conhecidos.has(caminho.toLowerCase())) {
      try {
        await azura("POST", S + "/files/mkdir", { currentDirectory: pai, name: parte });
      } catch (e) {
        /* Corrida/duplicada: se agora ela existe, segue; senão, erro claro. */
        const agora = await pastasDoServidor().catch(() => []);
        if (!agora.some(p => p.toLowerCase() === caminho.toLowerCase())) {
          const erro = new Error("Não consegui criar a pasta \"" + caminho +
            "\" no servidor: " + e.message);
          erro.status = e.status || 502;
          throw erro;
        }
      }
      conhecidos.add(caminho.toLowerCase());
    }
    pai = caminho;
  }
  /* Confere no servidor antes de comemorar: a pasta tem que aparecer
     na lista de pastas ou abrir (mesmo vazia) na listagem dela. */
  const depois = await pastasDoServidor().catch(() => []);
  const confirmada = depois.find(p => p.toLowerCase() === alvo.caminho.toLowerCase());
  if (!confirmada) {
    const lista = await azura("GET", S + "/files/list?currentDirectory=" +
      encodeURIComponent(alvo.caminho)).catch(() => null);
    if (!Array.isArray(lista) && !(lista && (lista.files || lista.items || lista.rows))) {
      const erro = new Error("O servidor aceitou criar a pasta \"" + alvo.caminho +
        "\", mas não confirmou que ela existe. Atualize a lista de pastas e confira antes de enviar músicas.");
      erro.status = 502;
      throw erro;
    }
  }
  return { caminho: confirmada || alvo.caminho, nome: alvo.nome, jaExistia: false };
}
/* Apagar uma pasta da biblioteca — SÓ se ela estiver vazia de verdade.
   O Alex pediu em 22/12/2026 para excluir a pasta "Sertanejo batidao"
   depois de juntar as músicas dela na "SERTANEJOS 2024-2025": as 4
   restantes foram apagadas, a pasta zerou, mas o nome continuou na
   lista porque o painel não tinha como apagar pasta. Aqui conferimos
   no servidor, na hora: a pasta tem que existir, não pode ter música
   nem subpasta dentro, e só então mandamos o delete em lote pelo
   caminho. Se ainda sobrar qualquer coisa dentro, nada é apagado.
   Depois relê a lista de pastas e só confirma se ela sumiu mesmo. */
async function apagarPastaVaziaBiblioteca(nomeBruto) {
  const alvo = normalizarCaminhoPastaNova(nomeBruto);
  const existentes = await pastasDoServidor();
  const caminho = existentes.find(p => p.toLowerCase() === alvo.caminho.toLowerCase());
  if (!caminho) {
    const e = new Error("Não achei a pasta \"" + alvo.caminho + "\" no servidor. Ela já pode ter sido apagada — atualize a lista de pastas.");
    e.status = 404; throw e;
  }
  const subpastas = existentes.filter(p =>
    p.toLowerCase().startsWith(caminho.toLowerCase() + "/"));
  if (subpastas.length) {
    const e = new Error("A pasta \"" + caminho + "\" ainda tem " + subpastas.length +
      " pasta(s) dentro dela, então não apaguei nada. Esvazie as pastas de dentro primeiro.");
    e.status = 409; throw e;
  }
  const lista = await azura("GET", S + "/files/list?currentDirectory=" +
    encodeURIComponent(caminho));
  const itens = Array.isArray(lista) ? lista : (lista.files || lista.items || lista.rows || []);
  if (itens.length) {
    const e = new Error("A pasta \"" + caminho + "\" ainda tem " + itens.length +
      " item(ns) dentro dela, então não apaguei nada. Mova ou apague as músicas primeiro e tente de novo.");
    e.status = 409; throw e;
  }
  /* AzuraCast BatchAction: arquivos vão em `files`, pastas em `dirs`.
     Mandar a pasta em `files` era aceito mas não apagava nada
     (fs->delete em diretório), e a pasta vazia continuava na lista. */
  await azuraLoteArquivos({ do: "delete", files: [], dirs: [caminho] });
  const depois = await pastasDoServidor().catch(() => null);
  if (depois && depois.some(p => p.toLowerCase() === caminho.toLowerCase())) {
    const e = new Error("O servidor aceitou apagar a pasta \"" + caminho +
      "\", mas ela ainda aparece na lista. Atualize a lista de pastas e confira antes de tentar de novo.");
    e.status = 502; throw e;
  }
  return { caminho, nome: caminho.split("/").pop() };
}
/* Atribui os arquivos à playlist preservando as outras playlists de
   cada um (mesmo PUT /file/{id} do editor/upload). Sem atribuição em
   lote conhecida nesta API: 4 em paralelo para os 1.440 não demorarem
   uma eternidade nem pesarem no servidor da rádio. Quem já está na
   playlist é contado e pulado, sem erro nem duplicação. */
async function atribuirArquivosPlaylist(arquivos, playlistId) {
  let atribuidos = 0, jaEstavam = 0;
  const falhas = [];
  let indice = 0;
  async function trabalhador() {
    while (indice < arquivos.length) {
      const arq = arquivos[indice++];
      try {
        let atuais = arq.playlists;
        if (!Array.isArray(atuais)) {
          const atual = await azura("GET", S + "/file/" + arq.id);
          atuais = (atual.playlists || [])
            .map(x => Number(typeof x === "object" ? x.id : x)).filter(Boolean);
        }
        if (atuais.includes(playlistId)) { jaEstavam++; continue; }
        await azura("PUT", S + "/file/" + arq.id,
          { playlists: [...new Set([...atuais, playlistId])] });
        atribuidos++;
      } catch (e) {
        falhas.push({ arquivo: arq.nome || String(arq.id), erro: e.message });
      }
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(4, arquivos.length) }, trabalhador));
  return { atribuidos, jaEstavam, falhas };
}

/* Garante as 6 vinhetas longas profissionais na playlist Vinhetas:
   reutiliza as que já estão na pasta vinhetas-longas/ do servidor,
   sobe as que faltam a partir dos MP3 do site (painel/vinhetas-longas/)
   e atribui todas à playlist sem duplicar. Usado pelo botão do painel
   e pela limpeza automática abaixo. */
const NOMES_VINHETAS_LONGAS = [1, 2, 3, 4, 5, 6]
  .map(n => "vinheta-longa-nova-" + n + ".mp3");
async function garantirVinhetasLongas(vinId) {
  let existentes = await listarArquivosPasta("vinhetas-longas").catch(() => []);
  const prontas = []; const falhasSubir = [];
  let subidas = 0, reutilizadas = 0;
  for (const nome of NOMES_VINHETAS_LONGAS) {
    let achado = existentes.find(i => i.nome === nome);
    if (achado) { reutilizadas++; prontas.push(achado); continue; }
    try {
      const mp3 = fs.readFileSync(path.join(__dirname, "painel", "vinhetas-longas", nome));
      if (!mp3.length) throw new Error("arquivo vazio no site");
      const enviado = await azura("POST", S + "/files",
        { path: "vinhetas-longas/" + nome, file: mp3.toString("base64") });
      let arquivoId = Number(enviado && (enviado.id ||
        (enviado.media && enviado.media.id))) || null;
      if (!arquivoId) {
        existentes = await listarArquivosPasta("vinhetas-longas").catch(() => existentes);
        achado = existentes.find(i => i.nome === nome);
        if (achado) arquivoId = achado.id;
      }
      if (!arquivoId) throw new Error("o servidor não devolveu o arquivo enviado");
      subidas++;
      prontas.push(achado && achado.id === arquivoId
        ? achado : { id: arquivoId, nome, playlists: null });
    } catch (e) {
      /* Pode já existir (clique repetido/corrida): localiza e reutiliza */
      existentes = await listarArquivosPasta("vinhetas-longas").catch(() => existentes);
      achado = existentes.find(i => i.nome === nome);
      if (achado) { reutilizadas++; prontas.push(achado); }
      else falhasSubir.push({ arquivo: nome, erro: e.message });
    }
  }
  const r = prontas.length
    ? await atribuirArquivosPlaylist(prontas, vinId)
    : { atribuidos: 0, jaEstavam: 0, falhas: [] };
  /* Grade mudou em 30/12/2026: as vinhetas longas antigas anunciam
     Dance 18h/Pagode 14h. Tira só da playlist Vinhetas; os arquivos
     continuam guardados na biblioteca, sem apagar nada. */
  let antigasFora = 0;
  if (prontas.length === NOMES_VINHETAS_LONGAS.length) {
    /* Tira da playlist QUALQUER outra faixa (antigas de qualquer pasta,
       ex. as 3 em vinhetas-homem1 que deixavam a playlist com 9);
       arquivo continua na biblioteca, nada é apagado. */
    const idsNovas = new Set(prontas.map(a => Number(a.id)));
    const vistos = new Map();
    try {
      const d = await azura("GET", S + "/files/list");
      for (const i of (Array.isArray(d) ? d : (d.files || d.items || d.rows || []))) {
        const m = i.media || i;
        const pls = (m.playlists || []).map(x => Number(typeof x === "object" ? x.id : x));
        if (m.id && pls.includes(vinId) && !idsNovas.has(Number(m.id)))
          vistos.set(Number(m.id), { id: Number(m.id),
            nome: String(i.name || m.path || "").split("/").pop(), playlists: pls });
      }
    } catch {}
    for (const pasta of ["vinhetas-longas", PASTA_VINHETAS_HOMEM1, "vinhetas", ""]) {
      for (const a of await listarArquivosPasta(pasta).catch(() => []))
        if (!idsNovas.has(Number(a.id)) && Array.isArray(a.playlists) && a.playlists.includes(vinId))
          vistos.set(Number(a.id), a);
    }
    const antigos = [...vistos.values()];
    for (const arq of antigos) {
      try {
        let atuais = arq.playlists;
        if (!Array.isArray(atuais)) {
          const atual = await azura("GET", S + "/file/" + arq.id);
          atuais = (atual.playlists || []).map(x => Number(typeof x === "object" ? x.id : x)).filter(Boolean);
        }
        if (atuais.includes(vinId)) {
          await azura("PUT", S + "/file/" + arq.id,
            { playlists: atuais.filter(id => id !== vinId) });
          antigasFora++;
        }
      } catch (e) { falhasSubir.push({ arquivo: arq.nome, erro: "tirar antiga da playlist: " + e.message }); }
    }
  }
  return { prontas, subidas, reutilizadas, falhasSubir, r, antigasFora,
    naPlaylist: r.atribuidos + r.jaEstavam };
}


/* ---------- grade nova 31/12/2026 ----------
   Seg–Sex sertanejo 04–20; Sáb/Dom sertanejo 04–16, Pagode 16–18,
   sertanejo 18–20; todo dia Dance 20–22 e Internacional 22–04.
   Dias do servidor: 0=domingo, 1=segunda ... 6=sábado. Mantém uma playlist
   principal de cada estilo e desativa duplicadas/agendamentos velhos
   sobrepostos, sem apagar playlist nem música da biblioteca. */
const GRADE_NOVA = {
  "sertanejos 2024-2025": [
    { start_time: 400, end_time: 2000, days: [1,2,3,4,5], loop_once: false },
    { start_time: 400, end_time: 1600, days: [6,0], loop_once: false },
    { start_time: 1800, end_time: 2000, days: [6,0], loop_once: false }
  ],
  "musicas de pagode": [
    { start_time: 1600, end_time: 1800, days: [6,0], loop_once: false }
  ],
  "dance": [
    { start_time: 2000, end_time: 2200, days: [0,1,2,3,4,5,6], loop_once: false }
  ],
  "internacional": [
    { start_time: 2200, end_time: 400, days: [0,1,2,3,4,5,6], loop_once: false }
  ]
};
let garantindoGradeNova = false;
function agendaNormalizada(itens) {
  return JSON.stringify(normalizarAgenda(itens)
    .map(({start_time,end_time,days,loop_once}) => ({start_time,end_time,days,loop_once}))
    .sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
async function garantirGradeNova(origem) {
  if (!AZURA_KEY || garantindoGradeNova) return null;
  garantindoGradeNova = true;
  const resumo = { ajustadas: [], desativadas: [], falhas: [] };
  try {
    const lista = await listarPlaylists();
    for (const [nome, agenda] of Object.entries(GRADE_NOVA)) {
      const candidatas = lista
        .filter(p => String(p.name || "").trim().toLowerCase() === nome)
        .sort((a,b) => Number(a.id) - Number(b.id));
      if (!candidatas.length) { resumo.falhas.push(nome + " não encontrada"); continue; }
      const principal = candidatas[0];
      if (!principal.is_enabled ||
          (principal.schedule_items || []).length !== normalizarAgenda(principal.schedule_items).length ||
          agendaNormalizada(principal.schedule_items) !== agendaNormalizada(agenda)) {
        await atualizarPlaylist(principal.id, { is_enabled: true, schedule_items: agenda });
        resumo.ajustadas.push(principal.name);
      }
      for (const duplicada of candidatas.slice(1)) {
        if (!duplicada.is_enabled) continue;
        await atualizarPlaylist(duplicada.id, { is_enabled: false });
        resumo.desativadas.push(duplicada.name + " #" + duplicada.id);
      }
    }
    if (resumo.ajustadas.length || resumo.desativadas.length || resumo.falhas.length)
      logPainel("Grade nova conferida (" + origem + "): ajustadas " +
        (resumo.ajustadas.join(", ") || "nenhuma") + "; duplicadas desativadas " +
        (resumo.desativadas.join(", ") || "nenhuma") +
        (resumo.falhas.length ? "; falhas: " + resumo.falhas.join("; ") : "") + ".");
    return resumo;
  } catch (e) {
    logPainel("Grade nova não conferiu (" + origem + "): " + e.message);
    resumo.falhas.push(e.message); return resumo;
  } finally { garantindoGradeNova = false; }
}
setTimeout(() => garantirGradeNova("subida do painel"), 4000).unref();
setInterval(() => garantirGradeNova("garantia"), 30 * 60 * 1000).unref();

/* ---------- limpeza automática das vozes antigas ----------
   Ordem do Alex em 18/12/2026, depois de ouvir a voz de mulher de
   novo no ar (vinheta curta antiga escondida numa pasta que o botão
   não varria): apagar TODAS as vozes antigas de uma vez, sem depender
   de clique dele. Ao iniciar o painel — e de novo a cada 30 minutos,
   como garantia — esta limpeza, usando a chave já existente:
   1) desliga as playlists antigas "Hora Certa 00h".."Hora Certa 23h"
      (voz de mulher; a "Hora Certa Minutos" do Homem 1 não é tocada);
   2) varre a biblioteca inteira (raiz e todas as pastas), tira de
      TODAS as playlists e APAGA os arquivos vinheta-1..4.mp3 de
      qualquer pasta (curtas antigas e as curtas Homem 1 — ele quer
      todas fora; ficam só as 6 vinheta-longa-*);
   3) garante as 6 vinhetas longas na playlist Vinhetas.
   Nunca apaga vinheta-longa-*, hora-HH-MM.mp3 (minutos Homem 1) nem
   música: só entra na lista quem casa exatamente com vinheta-[1-4].mp3.
   Idempotente: rodar de novo não apaga nem desliga nada a mais.
   Se a API falhar, registra no log e tenta no próximo ciclo, sem
   derrubar o painel nem a rádio. */
const RE_VINHETA_CURTA = /^vinheta-[1-4]\.mp3$/i;
let limpezaVozesRodando = false;
let limpezaVozesPrimeira = true;
async function limpezaAutomaticaVozesAntigas() {
  if (!AZURA_KEY || limpezaVozesRodando) return null;
  limpezaVozesRodando = true;
  const resumo = { horaCertaDesligadas: 0, apagadas: 0, apagadasDetalhe: [],
    longasNaPlaylist: 0, longasSubidas: 0, pastasVarridas: 0,
    varreduraCompleta: false, falhas: [] };
  try {
    let playlists = [];
    try { playlists = await listarPlaylists(); }
    catch (e) { resumo.falhas.push("listar playlists: " + e.message); }
    const { hora, vinhetas } = classificarPlaylists(playlists);
    for (const pl of hora) {
      if (!pl.is_enabled) continue;
      try {
        await atualizarPlaylist(pl.id, { is_enabled: false });
        resumo.horaCertaDesligadas++;
      } catch (e) {
        resumo.falhas.push("desligar " + pl.name + ": " + e.message);
      }
    }
    const { pastas, completa, erro: erroPastas } = await listarPastasBiblioteca();
    resumo.pastasVarridas = pastas.length;
    resumo.varreduraCompleta = completa;
    if (!completa)
      resumo.falhas.push("não consegui listar todas as pastas (" + erroPastas +
        "); varri só as conhecidas e a raiz");
    const candidatas = new Map();
    let indicePasta = 0;
    async function varrerPastaLimpeza() {
      while (indicePasta < pastas.length) {
        const pasta = pastas[indicePasta++];
        let itens;
        try { itens = await listarArquivosPasta(pasta); }
        catch (e) {
          resumo.falhas.push("pasta " + (pasta || "(raiz)") + ": " + e.message);
          continue;
        }
        for (const i of itens)
          if (RE_VINHETA_CURTA.test(i.nome) && !candidatas.has(i.id))
            candidatas.set(i.id, i);
      }
    }
    /* Uma pasta de cada vez: varrer 4 em paralelo pesava no servidor
       pequeno (2 GB) e a música trancava no ar (21/12/2026). */
    await varrerPastaLimpeza();
    for (const arq of candidatas.values()) {
      /* Trava de segurança: só apaga vinheta-[1-4].mp3, nunca longa,
         hora com minutos ou qualquer outro arquivo. */
      if (!RE_VINHETA_CURTA.test(arq.nome) ||
          /vinheta-longa/i.test(arq.nome) ||
          /^hora-\d{2}-\d{2}\.mp3$/i.test(arq.nome)) continue;
      try {
        let atuais = arq.playlists;
        if (!Array.isArray(atuais)) {
          const atual = await azura("GET", S + "/file/" + arq.id);
          atuais = (atual.playlists || [])
            .map(x => Number(typeof x === "object" ? x.id : x)).filter(Boolean);
        }
        if (atuais.length)
          await azura("PUT", S + "/file/" + arq.id, { playlists: [] });
      } catch (e) {
        resumo.falhas.push("tirar " + arq.nome + " das playlists: " + e.message);
      }
      try {
        await azura("DELETE", S + "/file/" + arq.id);
        resumo.apagadas++;
        const pastaArq = arq.caminho && arq.caminho.includes("/")
          ? arq.caminho.slice(0, arq.caminho.lastIndexOf("/"))
          : (arq.pasta || "");
        resumo.apagadasDetalhe.push({ arquivo: arq.nome, pasta: pastaArq || "(raiz)" });
      } catch (e) {
        resumo.falhas.push("apagar " + arq.nome + ": " + e.message);
      }
    }
    if (vinhetas) {
      try {
        const g = await garantirVinhetasLongas(Number(vinhetas.id));
        resumo.longasNaPlaylist = g.naPlaylist;
        resumo.longasSubidas = g.subidas;
        for (const f of g.falhasSubir)
          resumo.falhas.push("subir " + f.arquivo + ": " + f.erro);
        for (const f of g.r.falhas)
          resumo.falhas.push("colocar " + f.arquivo + " na playlist: " + f.erro);
      } catch (e) {
        resumo.falhas.push("garantir vinhetas longas: " + e.message);
      }
    } else if (playlists.length) {
      resumo.falhas.push("playlist Vinhetas não encontrada no servidor");
    }
    const mudou = resumo.apagadas || resumo.horaCertaDesligadas ||
      resumo.longasSubidas;
    if (limpezaVozesPrimeira || mudou || resumo.falhas.length) {
      const pastasApagadas = [...new Set(resumo.apagadasDetalhe.map(t => t.pasta))];
      logPainel("Limpeza automática das vozes antigas: " +
        resumo.apagadas + " vinheta(s) curta(s) apagada(s)" +
        (pastasApagadas.length ? " (de: " + pastasApagadas.join(", ") + ")" : "") +
        ", " + resumo.horaCertaDesligadas + " playlist(s) antiga(s) de hora certa desligada(s), " +
        resumo.longasNaPlaylist + " vinheta(s) longa(s) na playlist Vinhetas, " +
        resumo.pastasVarridas + " pasta(s) varrida(s)" +
        (resumo.varreduraCompleta ? "" : " (varredura incompleta)") +
        ", " + resumo.falhas.length + " falha(s)" +
        (resumo.falhas.length ? ": " + resumo.falhas.slice(0, 5).join("; ") : "") + ".");
    }
    limpezaVozesPrimeira = false;
    return resumo;
  } catch (e) {
    logPainel("Limpeza automática das vozes antigas falhou: " + e.message +
      " — tento de novo no próximo ciclo.");
    resumo.falhas.push(e.message);
    return resumo;
  } finally { limpezaVozesRodando = false; }
}
/* Ao subir, já deixa as playlists que nunca tocam sozinhas no tipo
   "custom" (pedidos e disparos): sem esperar o próximo pedido, a
   playlist antiga não repete música/anúncio sozinha (21/12/2026).
   Só grava se estiver diferente; falha aqui não derruba nada. */
function garantirPlaylistsSistema(origem) {
  garantirPlaylistPedidosOuvinte(true).catch(e =>
    logPainel("Playlist de pedidos não conferiu (" + origem + "): " + e.message));
  garantirPlaylistDisparos(true).catch(e =>
    logPainel("Playlist de disparos não conferiu (" + origem + "): " + e.message));
  garantirPlaylistHoraMinutos().catch(e =>
    logPainel("Playlist Hora Certa Minutos não conferiu (" + origem + "): " + e.message));
}
setTimeout(() => garantirPlaylistsSistema("subida do painel"), 9000).unref();
/* Garantia: se alguma playlist do sistema sair do tipo que nunca
   toca sozinha, volta sozinha em até 30 minutos — sem gravar nada
   quando já está certa. */
setInterval(() => garantirPlaylistsSistema("garantia"), 30 * 60 * 1000).unref();
/* Vigia da fila contra cópia repetida da música recém-pedida. */
setTimeout(() => { vigiaFilaPedidos().catch(() => {}); }, 12000).unref();
setInterval(() => { vigiaFilaPedidos().catch(() => {}); }, 25000).unref();
setTimeout(() => { limpezaAutomaticaVozesAntigas().catch(() => {}); }, 2000).unref();
setInterval(() => { limpezaAutomaticaVozesAntigas().catch(() => {}); },
  30 * 60 * 1000).unref();

/* ---------- leitura automática de mensagens (Disparar > Texto) ----------
   Pedido do Alex em 17/12/2026: ele escreve a mensagem e o painel lê
   em voz de locutor, sem ele precisar gravar. A voz é a masculina
   pt-BR-AntonioNeural do Microsoft Edge TTS (gratuita, sem chave; a
   voz Homem 1 original era TTS interno da Muse e não existe no
   Railway). O painel gera o MP3 aqui, sobe para a pasta
   disparos-texto/ do servidor da rádio, coloca na playlist
   "Disparos de Texto" (nunca toca sozinha, aceita pedidos) e
   enfileira com enfileirarMedia — toca depois da fila atual.
   Se a geração falhar, erro honesto e nada é enfileirado. */
const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_VOZ = "pt-BR-AntonioNeural";
const PASTA_DISPAROS_TEXTO = "disparos-texto";
const RE_PLAYLIST_DISPAROS = /^disparos de texto$/i;
const CAMPOS_PLAYLIST_DISPAROS = {
  name: "Disparos de Texto",
  /* "custom" (avançada) nunca toca sozinha: quem dispara é o painel.
     "once_per_x_songs" com 10000 faz o servidor repetir o anúncio
     sozinho (mesma causa da música repetida em 21/12/2026). */
  type: "custom",
  is_enabled: true,
  is_jingle: true,
  include_in_requests: true,
  include_in_on_demand: false,
  include_in_automation: false,
  avoid_duplicates: false
};
/* Token Sec-MS-GEC v2 que o serviço do Edge exige (CS64 + SHA-256
   modificado sobre os ticks arredondados a 5 minutos). Porte do
   algoritmo público do projeto edge-tts (drm.py) para JS puro —
   conferido byte a byte contra a biblioteca em 17/12/2026. */
const EDGE_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function edgeSecMsGec() {
  const u32 = x => x >>> 0;
  const rol16 = v => u32((v << 16) | (v >>> 16));
  const rotr = (v, n) => u32((v >>> n) | (v << (32 - n)));
  const sigma0 = v => u32(rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3));
  const sigma1 = v => u32(rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10));
  const kBloco = EDGE_K.slice(); kBloco[14] = 0xc9dc06a7;
  const rodadas = (estado, palavras, primeira) => {
    let [a, b, c, d, e, f, g, h] = estado;
    const consts = primeira === 14 ? kBloco : EDGE_K;
    for (let i = primeira; i < 64; i++) {
      const t1 = u32(h + u32(rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) +
        u32(g ^ (e & (f ^ g))) + consts[i] + palavras[i]);
      const t2 = u32(u32(rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) +
        u32((a & b) | (c & (a | b))));
      h = g; g = f; f = e; e = u32(d + t1); d = c; c = b; b = a; a = u32(t1 + t2);
    }
    return [a, b, c, d, e, f, g, h];
  };
  const expandir = (palavras, primeira) => {
    for (let i = primeira; i < 64; i++)
      palavras.push(u32(sigma1(palavras[i-2]) + palavras[i-7] +
        sigma0(palavras[i-15]) + palavras[i-16]));
  };
  let ticks = Date.now() / 1000 + 11644473600;
  ticks -= ticks % 300;
  ticks *= 1e7;
  const dados = Buffer.from(ticks.toFixed(0) + EDGE_TOKEN, "ascii");
  /* SHA-256 modificado do token (init salgado pelos 7 primeiros bytes) */
  const escala = [0xeb24bf9e,0x1558691f,0xa0c09ee2,0x0cfa32ba,0xa622ee8c,0xd1dd9491,0xc0dd25a0,0xf9e70ab6,0xf0c31573,0x7058ce4e,0x7188e606,0x00e5ab33,0xd258b060,0x72766564];
  const palavrasInit = new Array(14).fill(0);
  palavrasInit.push(dados.readUIntBE(0, 3), dados.readUInt32BE(3));
  for (let i = 16; i < 30; i++) {
    let v = escala[i - 16];
    if (i - 2 >= 14) v += i === 16 ? u32(sigma1(palavrasInit[i-2]) ^ 0x000b92c0) : sigma1(palavrasInit[i-2]);
    if (i - 7 >= 14) v += palavrasInit[i-7];
    if (i - 15 >= 14) v += i === 29 ? u32(sigma0(palavrasInit[i-15]) ^ 0x059c0b80) : sigma0(palavrasInit[i-15]);
    palavrasInit.push(u32(v));
  }
  palavrasInit.push(u32(sigma1(palavrasInit[28]) + palavrasInit[23] +
    sigma0(palavrasInit[15]) + palavrasInit[14] + 0xc9dc06a7 - EDGE_K[14]));
  expandir(palavrasInit, 31);
  const inicial = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const estadoBase = [0xfd9fbea2,0x91243ce7,0xbe499094,0xcd2e1e0a,0x6c006f49,0x04bd35ab,0xfeb0a7e4,0x03effbd2];
  let estado = inicial.map((x, i) => u32(x + rodadas(estadoBase, palavrasInit, 14)[i]));
  const comprimento = 57 + dados.length;
  const zeros = ((55 - comprimento) % 64 + 64) % 64;
  const fimLen = Buffer.alloc(8); fimLen.writeBigUInt64BE(BigInt(comprimento * 8));
  const padded = Buffer.concat([dados.subarray(7), Buffer.from([0x80]), Buffer.alloc(zeros), fimLen]);
  for (let off = 0; off < padded.length; off += 64) {
    const palavras = [];
    for (let i = 0; i < 16; i++) palavras.push(padded.readUInt32BE(off + i * 4));
    expandir(palavras, 16);
    const trabalho = rodadas(estado, palavras, 0);
    estado = estado.map((x, i) => u32(x + trabalho[i]));
  }
  const digest = Buffer.alloc(32);
  estado.forEach((x, i) => digest.writeUInt32BE(x, i * 4));
  /* CS64 sobre os mesmos dados */
  const chaveA = u32(digest.readUInt32LE(0) | 1);
  const chaveB = u32(digest.readUInt32LE(4) | 1);
  const fatores = [u32(Math.imul(chaveA, 0x82893933)), u32(Math.imul(chaveB, 0x82893933))];
  const coef = [[0xe82e91b1,0xb32700d0],[0x44de24c6,0x88dff51d],[0x3beb65bc,0x29514038],[0xc89c5933,0xb328cbdf],[0x8d1ec211,0xd405b4d5],[0x314ef5d5,0x26e55f3c],[0xe92491b1,0x607801c6],[0xf0a5b9d5,0x82b2c1fb],[0x06064cf3,0xfa51a3da],[0xda79fa60,0x207cc464],[0xbed20560,0x3c3c74f3],[0x89f9c9f8,0xd2d14b61],[0x35fa38c6,0xbb04a2c1],[0xcb49e3c6,0xc5626167]];
  const termos = coef.map(([c], i) => u32(Math.imul(c, fatores[i % 2])));
  const desloc = coef.map(([, o]) => o);
  const bruto = Buffer.concat([Buffer.from([0]), dados]);
  const cheio = Buffer.concat([bruto, Buffer.alloc((4 - (bruto.length % 4)) % 4)]);
  const palavras = [];
  for (let i = 0; i < cheio.length; i += 4) palavras.push(cheio.readUInt32LE(i));
  if (palavras.length % 2) palavras.push(0);
  palavras.forEach((palavra, i) => {
    let termo = Math.imul(palavra, i % 2 === 0 ? chaveA : chaveB);
    let offset = Math.imul(rol16(palavra), i % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (i === 0) { termo += Math.imul(0xf2f90b1a, fatores[0]); offset += 0x0b1a0000; }
    termos.push(u32(termo)); desloc.push(u32(offset));
  });
  let swapAcc = 0, swapLast = 0, est = 0, acc = 0;
  for (let i = 0; i < termos.length; i += 2) {
    const x = termos[i], y = termos[i + 1];
    let t = rol16(u32(desloc[i] + x));
    let q = u32(Math.imul(t, 0x76f50f34));
    swapAcc = u32(swapAcc + u32(Math.imul(rol16(q), 0xc3efea97) + q));
    t = rol16(u32(desloc[i + 1] + y));
    q = u32(Math.imul(t, 0x1881ce3c));
    swapLast = u32(Math.imul(rol16(q), 0x35bd1ec9) + q);
    swapAcc = u32(swapAcc + swapLast);
    est = u32(Math.imul(est, chaveA) + x);
    est = u32(Math.imul(rol16(est), 0xcf98b111));
    est = u32(Math.imul(rol16(est), 0x87085b9f));
    est = u32(Math.imul(rol16(est), 0x12ceb96d));
    est = u32(Math.imul(rol16(est), 0x257e1d83));
    acc = u32(acc + est);
    t = u32(Math.imul(est, chaveB) + y);
    t = u32(Math.imul(rol16(t), 0xa27416f5));
    t = u32(Math.imul(rol16(t), 0xd38396ff));
    est = u32(Math.imul(rol16(u32(Math.imul(rol16(t), 0x7c932b89))), 0xbfa49f69));
    acc = u32(acc + est);
  }
  const cs = Buffer.alloc(8);
  cs.writeUInt32LE(u32(swapLast ^ est), 0);
  cs.writeUInt32LE(u32(swapAcc ^ acc), 4);
  return cs.toString("hex").toUpperCase() + "-" + digest.toString("hex").toUpperCase();
}
function edgeFrameTexto(texto) {
  const dados = Buffer.from(texto, "utf8");
  const mascara = crypto.randomBytes(4);
  let cab;
  if (dados.length < 126) { cab = Buffer.alloc(2); cab[1] = 0x80 | dados.length; }
  else { cab = Buffer.alloc(4); cab[1] = 0x80 | 126; cab.writeUInt16BE(dados.length, 2); }
  cab[0] = 0x81;
  const mascarado = Buffer.alloc(dados.length);
  for (let i = 0; i < dados.length; i++) mascarado[i] = dados[i] ^ mascara[i % 4];
  return Buffer.concat([cab, mascara, mascarado]);
}
/* Abre o WebSocket do Edge TTS. No Railway a conexão é direta; se o
   ambiente tiver HTTPS_PROXY (teste local), tunela por CONNECT. */
function edgeConectar() {
  return new Promise((resolve, reject) => {
    const host = "speech.platform.bing.com";
    const opcoesTls = { servername: host };
    if (process.env.SSL_CERT_FILE) {
      try { opcoesTls.ca = fs.readFileSync(process.env.SSL_CERT_FILE); } catch {}
    }
    const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy || "";
    if (!proxyUrl) {
      const seguro = tls.connect(Object.assign({ host, port: 443 }, opcoesTls),
        () => resolve({ socket: seguro, resto: Buffer.alloc(0) }));
      seguro.on("error", reject);
      return;
    }
    let proxy;
    try { proxy = new URL(proxyUrl); } catch { return reject(new Error("Proxy de saída inválido.")); }
    const sock = net.connect(Number(proxy.port) || 3128, proxy.hostname, () => {
      const auth = proxy.username
        ? "\r\nProxy-Authorization: Basic " + Buffer.from(
            decodeURIComponent(proxy.username) + ":" +
            decodeURIComponent(proxy.password || "")).toString("base64")
        : "";
      sock.write("CONNECT " + host + ":443 HTTP/1.1\r\nHost: " + host + ":443" + auth + "\r\n\r\n");
    });
    let pre = Buffer.alloc(0);
    sock.on("error", reject);
    sock.on("data", function aoPre(chunk) {
      pre = Buffer.concat([pre, chunk]);
      const fim = pre.indexOf("\r\n\r\n");
      if (fim < 0) return;
      sock.removeListener("data", aoPre);
      if (!/^HTTP\/1\.[01] 200/.test(pre.toString("utf8", 0, fim)))
        return reject(new Error("O proxy recusou a conexão com o serviço de voz."));
      const resto = pre.subarray(fim + 4);
      const seguro = tls.connect(Object.assign({ socket: sock }, opcoesTls),
        () => resolve({ socket: seguro, resto }));
      seguro.on("error", reject);
    });
  });
}
/* SSML da fala: velocidade e volume ajustáveis. Pausa com <break>
   NÃO entra: conferido em 21/12/2026, o serviço de voz do Edge
   fecha a conexão sem mandar áudio quando o SSML tem <break> — a
   respiração entre as frases vem dos pontos no texto (frases
   curtas) e a pausa antes da música é silêncio de verdade
   acrescentado no fim do MP3 (acrescentarSilencioMp3). */
function montarSsmlFalado(texto, opcoesVoz) {
  const op = opcoesVoz || {};
  const escXml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const rate = /^[+-]\d{1,3}%$/.test(op.rate || "") ? op.rate : "+0%";
  const volume = /^[+-]\d{1,3}%$/.test(op.volume || "") ? op.volume : "+0%";
  return "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='pt-BR'>" +
    "<voice name='" + EDGE_VOZ + "'><prosody pitch='+0Hz' rate='" + rate +
    "' volume='" + volume + "'>" + escXml(String(texto || "").trim()) +
    "</prosody></voice></speak>";
}
/* Acrescenta silêncio no fim do MP3 repetindo o último quadro (que
   já é silêncio da própria voz). É a pausa antes da música pedida:
   mesmo se o AutoDJ adiantar a próxima faixa alguns instantes, ele
   come o silêncio, não o fim da fala (Alex, 21/12/2026: "cortando
   o final... a música em cima da fala"). Se o MP3 não for do
   formato esperado, devolve o áudio como veio. */
function acrescentarSilencioMp3(mp3, ms) {
  const extra = Math.min(Math.max(Math.round(Number(ms) || 0), 0), 5000);
  if (!extra || !Buffer.isBuffer(mp3) || mp3.length < 4) return mp3;
  const cab = mp3.readUInt32BE(0);
  if ((cab >>> 21) !== 0x7ff) return mp3; /* sem sincronismo MP3 */
  const versao = (cab >>> 19) & 3;        /* 3=MPEG1, 2=MPEG2, 0=MPEG2.5 */
  const camada = (cab >>> 17) & 3;        /* 1=Layer III */
  if (versao === 1 || camada !== 1) return mp3;
  const idxBitrate = (cab >>> 12) & 15;
  const idxAmostragem = (cab >>> 10) & 3;
  const preenchimento = (cab >>> 9) & 1;
  const bitrates = versao === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const amostragens = versao === 3 ? [44100, 48000, 32000]
    : versao === 2 ? [22050, 24000, 16000] : [11025, 12000, 8000];
  const bitrate = (bitrates[idxBitrate] || 0) * 1000;
  const amostragem = amostragens[idxAmostragem] || 0;
  if (!bitrate || !amostragem) return mp3;
  const coef = versao === 3 ? 144 : 72;
  const tamanhoQuadro = Math.floor(coef * bitrate / amostragem) + preenchimento;
  if (tamanhoQuadro < 32 || mp3.length < tamanhoQuadro) return mp3;
  const quadrosInteiros = Math.floor(mp3.length / tamanhoQuadro);
  const amostrasPorQuadro = versao === 3 ? 1152 : 576;
  const msPorQuadro = amostrasPorQuadro * 1000 / amostragem;
  const repetir = Math.max(1, Math.round(extra / msPorQuadro));
  const ultimoQuadro = mp3.subarray(
    (quadrosInteiros - 1) * tamanhoQuadro, quadrosInteiros * tamanhoQuadro);
  const partes = [mp3.subarray(0, quadrosInteiros * tamanhoQuadro)];
  for (let i = 0; i < repetir; i++) partes.push(ultimoQuadro);
  return Buffer.concat(partes);
}
async function gerarAudioTexto(texto, opcoesVoz) {
  try {
    const mp3 = await gerarAudioTextoUmaVez(texto, opcoesVoz);
    return acrescentarSilencioMp3(mp3, opcoesVoz && opcoesVoz.pausaFinalMs);
  } catch (e) {
    /* Uma nova tentativa sozinho: falha passageira do serviço de
       voz não pode deixar o pedido sem anúncio. */
    await new Promise(r => setTimeout(r, 800));
    const mp3 = await gerarAudioTextoUmaVez(texto, opcoesVoz);
    return acrescentarSilencioMp3(mp3, opcoesVoz && opcoesVoz.pausaFinalMs);
  }
}
async function gerarAudioTextoUmaVez(texto, opcoesVoz) {
  const limpo = String(texto || "").trim();
  if (!limpo) throw new Error("Escreva a mensagem primeiro.");
  if (limpo.length > 300) throw new Error("A mensagem pode ter no máximo 300 caracteres.");
  const { socket, resto } = await edgeConectar();
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID().replace(/-/g, "");
    let buf = resto, upgradeOk = false, terminou = false;
    const partes = [];
    const timer = setTimeout(() => falhar(new Error(
      "O serviço de voz demorou demais e não respondeu. Tente de novo.")), 30000);
    function falhar(e) {
      if (terminou) return;
      terminou = true; clearTimeout(timer); socket.destroy();
      reject(e);
    }
    function pronto() {
      if (terminou) return;
      terminou = true; clearTimeout(timer); socket.destroy();
      const audio = Buffer.concat(partes);
      if (!audio.length)
        return reject(new Error("O serviço de voz não devolveu áudio. Nada foi enfileirado."));
      resolve(audio);
    }
    socket.on("error", e => falhar(new Error(
      "Não consegui falar com o serviço de voz (" + e.message + "). Nada foi enfileirado.")));
    socket.on("close", () => { if (!terminou) partes.length ? pronto() :
      falhar(new Error("O serviço de voz fechou sem mandar áudio. Nada foi enfileirado.")); });
    socket.write(
      "GET /consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=" + EDGE_TOKEN +
      "&Sec-MS-GEC=" + edgeSecMsGec() +
      "&Sec-MS-GEC-Version=2-143.0.3650.75&ConnectionId=" + id + " HTTP/1.1\r\n" +
      "Host: speech.platform.bing.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: " + crypto.randomBytes(16).toString("base64") + "\r\n" +
      "Sec-WebSocket-Version: 13\r\n" +
      "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0\r\n" +
      "Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold\r\n" +
      "Pragma: no-cache\r\nCache-Control: no-cache\r\n" +
      "Accept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-US,en;q=0.9\r\n" +
      "Cookie: muid=" + crypto.randomBytes(16).toString("hex").toUpperCase() + ";\r\n\r\n");
    socket.on("data", chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgradeOk) {
        const fim = buf.indexOf("\r\n\r\n");
        if (fim < 0) return;
        const cabecalho = buf.toString("utf8", 0, fim);
        if (!/^HTTP\/1\.[01] 101/.test(cabecalho))
          return falhar(new Error("O serviço de voz recusou a conexão (" +
            (cabecalho.split("\r\n")[0] || "sem resposta") + "). Nada foi enfileirado."));
        upgradeOk = true;
        buf = buf.subarray(fim + 4);
        socket.write(edgeFrameTexto(
          "X-Timestamp:" + new Date().toISOString() + "\r\n" +
          "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
          JSON.stringify({ context: { synthesis: { audio: {
            metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "true" },
            outputFormat: "audio-24khz-48kbitrate-mono-mp3" } } } })));
        socket.write(edgeFrameTexto(
          "X-RequestId:" + id + "\r\nContent-Type:application/ssml+xml\r\n" +
          "X-Timestamp:" + new Date().toISOString() + "Z\r\nPath:ssml\r\n\r\n" +
          montarSsmlFalado(limpo, opcoesVoz)));
      }
      while (buf.length >= 2) {
        const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (op === 2) {
          if (payload.length < 2) continue;
          const hlen = payload.readUInt16BE(0);
          if (/Path:audio/.test(payload.toString("utf8", 2, 2 + hlen)))
            partes.push(payload.subarray(2 + hlen));
        } else if (op === 1 && /Path:turn\.end/.test(payload.toString("utf8"))) {
          return pronto();
        } else if (op === 8) {
          return partes.length ? pronto() :
            falhar(new Error("O serviço de voz fechou sem mandar áudio. Nada foi enfileirado."));
        }
      }
    });
  });
}
async function garantirPlaylistDisparos(forcar) {
  if (!forcar && cachePlaylistDisparos.playlist &&
      Date.now() - cachePlaylistDisparos.quando < 5 * 60 * 1000)
    return cachePlaylistDisparos.playlist;
  const lista = await listarPlaylists();
  let playlist = lista.find(p => RE_PLAYLIST_DISPAROS.test(String(p.name || "").trim())) || null;
  if (!playlist) {
    playlist = await azura("POST", S + "/playlists",
      Object.assign({ play_per_songs: 10000 }, CAMPOS_PLAYLIST_DISPAROS));
  } else if (playlistDiverge(playlist, CAMPOS_PLAYLIST_DISPAROS)) {
    playlist = await atualizarPlaylist(playlist.id, CAMPOS_PLAYLIST_DISPAROS);
  }
  if (!playlist || !playlist.id)
    throw new Error("Não consegui preparar a playlist Disparos de Texto no servidor.");
  /* Sem "interrupt": essa opção corta o que está tocando e monta a
     fala por cima — o anúncio tem que entrar entre faixas inteiras. */
  const opcoesBackend = Array.isArray(playlist.backend_options)
    ? playlist.backend_options : [];
  if (opcoesBackend.includes("interrupt")) {
    try {
      playlist = await atualizarPlaylist(playlist.id,
        { backend_options: opcoesBackend.filter(o => o !== "interrupt") });
    } catch (e) {
      logPainel("Não consegui tirar o interrupt da playlist de disparos: " + e.message);
    }
  }
  cachePlaylistDisparos = { quando: Date.now(), playlist };
  return playlist;
}
/* Zera cue/fade gravados no arquivo da fala. Na subida, o servidor
   analisa o MP3 e pode gravar cue_out/fade_overlap — é isso que faz
   a música seguinte entrar antes de a fala terminar, cortando o
   final (mesmo cuidado que já existia para as vinhetas longas;
   faltava no anúncio do pedido — Alex ouviu em 21/12/2026).
   Só mexe em campo que já existe; falha aqui não perde o pedido,
   porque a pausa de silêncio no fim do áudio segura a fala. */
async function zerarCueFadeArquivo(arquivoId) {
  try {
    const atual = await azura("GET", S + "/file/" + arquivoId);
    const extra = atual && atual.extra_metadata &&
      typeof atual.extra_metadata === "object" ? atual.extra_metadata : null;
    if (!extra) return false;
    const novo = Object.assign({}, extra);
    let mudou = false;
    for (const campo of ["cue_in", "fade_in", "fade_out", "fade_overlap"])
      if (campo in novo && Number(novo[campo])) { novo[campo] = 0; mudou = true; }
    for (const campo of ["cue_out", "cross_start_next"])
      if (campo in novo && novo[campo] !== null && novo[campo] !== undefined) {
        novo[campo] = null; mudou = true;
      }
    if (!mudou) return false;
    await azura("PUT", S + "/file/" + arquivoId, { extra_metadata: novo });
    return true;
  } catch (e) {
    logPainel("Não consegui zerar cue/fade da fala (" + e.message +
      "); a pausa no fim do áudio segura o anúncio.");
    return false;
  }
}
/* Gera a voz, sobe o MP3, atribui à playlist e enfileira. Qualquer
   falha no caminho vira erro honesto — nunca finge que tocou. */
async function dispararTextoFalado(texto, opcoes) {
  const mp3 = await gerarAudioTexto(texto, opcoes && opcoes.voz);
  const nome = "disparo-" + Date.now() + "-" +
    crypto.randomBytes(3).toString("hex") + ".mp3";
  const destino = PASTA_DISPAROS_TEXTO + "/" + nome;
  const enviado = await azura("POST", S + "/files",
    { path: destino, file: mp3.toString("base64") });
  let arquivoId = Number(enviado && (enviado.id ||
    (enviado.media && enviado.media.id))) || null;
  let uniqueId = (enviado && (enviado.unique_id ||
    (enviado.media && enviado.media.unique_id))) || null;
  if (!arquivoId) {
    const itens = await listarArquivosPasta(PASTA_DISPAROS_TEXTO);
    const achado = itens.find(i => i.nome === nome);
    if (achado) { arquivoId = achado.id; uniqueId = achado.uniqueId || uniqueId; }
  }
  if (!arquivoId)
    throw new Error("O áudio foi gerado e enviado, mas não achei o arquivo no servidor para enfileirar.");
  const playlist = await garantirPlaylistDisparos();
  const atribuicao = await atribuirArquivosPlaylist(
    [{ id: arquivoId, nome, playlists: null }], playlist.id);
  if (atribuicao.falhas.length)
    throw new Error("Não consegui colocar a mensagem na playlist de disparos: " +
      atribuicao.falhas[0].erro);
  /* Antes de enfileirar: sem cue/fade, a fala toca inteira e a
     música seguinte não monta no fim dela. */
  await zerarCueFadeArquivo(arquivoId);
  if (!opcoes || opcoes.enfileirar !== false)
    await enfileirarMedia({ id: arquivoId, uniqueId });
  return { arquivoId, uniqueId, nome, bytes: mp3.length };
}

async function passoVigia() {
  const cfg = lerStreaming().horaMinutos || {};
  if (!cfg.ligado || !AZURA_KEY || vigia.rodando) return;
  vigia.rodando = true;
  try {
    const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
      { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return;
    const d = await r.json();
    const np = d && d.now_playing;
    if (!np || !np.song) return;
    const chave = (np.song.id || "") + "|" + (np.song.title || "") + "|" + (np.played_at || "");
    if (chave === vigia.ultimaMusica) return;
    const primeira = vigia.ultimaMusica === null;
    vigia.ultimaMusica = chave;
    /* A vinheta dura ~4 segundos e o vigia consulta a cada 20s: quase
       nunca ele a vê tocando, e desdeVinheta ficava null para sempre
       depois de cada reinício do painel — a hora certa nunca falava
       (conferido em 18/12/2026: madrugada e manhã sem nenhuma hora
       certa, mesmo com a frequência em 12). A fonte confiável é o
       histórico que vem na mesma resposta: contamos as músicas depois
       da última vinheta do histórico (mais a atual). */
    const historico = Array.isArray(d.song_history) ? d.song_history : [];
    let desdeHist = null, achouVinheta = false;
    for (const item of historico) {
      const textoItem = (((item && item.song && item.song.title) || "") + " " +
        ((item && item.playlist) || "")).toLowerCase();
      if (/vinheta/.test(textoItem)) { achouVinheta = true; if (desdeHist === null) desdeHist = 0; break; }
      if (!ehJingle(item)) desdeHist = (desdeHist === null ? 0 : desdeHist) + 1;
    }
    if (!achouVinheta) desdeHist = null; /* vinheta fora do histórico: não inventa */
    if (desdeHist !== null && !ehJingle(np)) vigia.desdeVinheta = desdeHist + 1;
    if (ehJingle(np)) {
      /* vinheta tocou: zera a contagem para a hora certa cair longe dela
         (a própria hora certa não zera, senão ela se esconderia) */
      const texto = ((np.song.title || "") + " " + (np.playlist || "")).toLowerCase();
      if (/vinheta/.test(texto)) vigia.desdeVinheta = 0;
      return;
    }
    if (primeira) return;
    vigia.contadas++;
    if (desdeHist === null && vigia.desdeVinheta !== null) vigia.desdeVinheta++;
    const frequencia = Math.min(100, Math.max(1, Number(cfg.frequencia) || 5));
    if (vigia.contadas < frequencia) return;
    /* Não embola com a vinheta (pedido do Alex em 17/12/2026): quem
       decide é a posição calculada abaixo a partir da fila inteira.
       Vetar só porque a próxima é vinheta fecharia a única janela em
       que a hora certa cai separada, porque ela entra depois da fila,
       não logo depois da música atual. Se a última da fila for
       vinheta, a hora cairia colada nela: espera. */
    const fila = await fimDaFila(np, d);
    if (fila.ultimoEhVinheta) return;
    /* Separada da vinheta de verdade (pedido do Alex em 17/12/2026:
       "Eu quero ela separada, não deixa junto não"). A vinheta toca a
       cada 5 músicas e a hora certa só entra depois da fila do AutoDJ,
       então calculamos onde ela vai cair em relação à vinheta mais
       perto: só dispara se cair no meio do caminho entre duas
       vinhetas (2 ou 3 músicas depois de uma vinheta), nunca colada
       antes ou depois de uma. Se a vinheta já está na fila, quem
       manda é quantas músicas vêm depois dela na fila; se não está,
       contam as músicas desde a última vinheta mais as da fila.
       (A versão anterior vetava qualquer vinheta na fila e, com a
       fila de 3 músicas do AutoDJ, a posição nunca dava 2 ou 3 —
       a hora certa simplesmente nunca falava, conferido no
       histórico de 18/12/2026 de madrugada.) Se ainda não vimos uma
       vinheta desde que o painel ligou, espera a primeira passar. */
    /* Posição onde a hora certa cairia em relação à última vinheta.
       musicasAposVinheta pode passar de 5 (fila com itens passados),
       por isso o módulo: o ciclo da vinheta é de 5 músicas. */
    const posicao = fila.musicasAposVinheta !== null &&
        fila.musicasAposVinheta !== undefined
      ? fila.musicasAposVinheta % 5
      : vigia.desdeVinheta !== null
        ? (vigia.desdeVinheta + (fila.musicasNaFila || 0)) % 5
        : null;
    /* Nunca muda para sempre: passou muito da frequência, dispara na
       primeira janela razoável — só não cola direto numa vinheta
       (posição 0 = logo depois dela; 5/0 do ciclo = logo antes da
       próxima). Sem saber a posição (desdeVinheta null e sem vinheta
       na fila), o limite de espera também destrava. */
    const atrasada = vigia.contadas >= frequencia + 5;
    const muitoAtrasada = vigia.contadas >= frequencia + 10;
    const janelaBoa = posicao === 2 || posicao === 3;
    const janelaAceitavel = posicao !== null && posicao >= 1 && posicao <= 4;
    if (!janelaBoa && !(atrasada && (janelaAceitavel || posicao === null)) &&
        !muitoAtrasada) return;
    try {
      const alvo = await dispararHoraMinutos(np, d, fila);
      vigia.contadas = 0; /* só zera depois de disparar: erro tenta de novo na próxima música, não daqui a 12 */
      vigia.ultimoDisparo = { quando: new Date().toISOString(),
        horaFalada: alvo.hora + ":" + alvo.minuto };
      const dados = lerStreaming();
      dados.horaMinutos.ultimoDisparo = vigia.ultimoDisparo;
      dados.horaMinutos.ultimoErro = null;
      salvarStreaming(dados);
      logPainel("Hora certa com minutos disparada: " + alvo.hora + ":" + alvo.minuto + ".");
    } catch (e) {
      const dados = lerStreaming();
      dados.horaMinutos.ultimoErro = e.message;
      salvarStreaming(dados);
    }
  } catch {} finally {
    vigia.rodando = false;
    /* guarda contagem/última música/último disparo no volume a cada
       mudança: redeploy no meio das 12 músicas não zera mais nada */
    salvarVigiaHora();
  }
}
setInterval(passoVigia, 20000).unref();


/* ---------- Avisos do sino: pedidos e recados novos ----------
   Os dados são os reais do site (DATA_DIR/db.json, lidos na hora).
   "Novo" = chegou depois da última vez que o Alex abriu o sino; essa
   marca fica em DATA_DIR/painel-avisos.json. Pedido já tocado não
   conta como novo. Nada de número inventado. */
function lerAvisos() {
  try {
    const d = JSON.parse(fs.readFileSync(AVISOS_FILE, "utf8"));
    return { pedidosVistosAte: Number(d.pedidosVistosAte) || 0,
      recadosVistosAte: Number(d.recadosVistosAte) || 0 };
  } catch { return { pedidosVistosAte: 0, recadosVistosAte: 0 }; }
}
function salvarAvisos(a) {
  try {
    const tmp = AVISOS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(a, null, 2));
    fs.renameSync(tmp, AVISOS_FILE);
  } catch {}
}
function resumoAvisos() {
  const site = lerSiteDB();
  const marca = lerAvisos();
  const notif = (lerStreaming().preferencias || {}).notificacoes || {};
  const pedidos = notif.pedidos === false ? [] : (Array.isArray(site.pedidos) ? site.pedidos : [])
    .filter(x => x && !x.tocado && Number(x.quando) > marca.pedidosVistosAte);
  const recados = notif.recados === false ? [] : (Array.isArray(site.recados) ? site.recados : [])
    .filter(x => x && Number(x.quando) > marca.recadosVistosAte);
  const itens = [
    ...pedidos.slice(0, 8).map(x => ({ tipo: "pedido", id: String(x.id || ""),
      nome: textoLimpo(x.nome, 60), texto: textoLimpo(x.pedido, 200),
      quando: Number(x.quando) || 0 })),
    ...recados.slice(0, 8).map(x => ({ tipo: "recado", id: String(x.id || ""),
      nome: textoLimpo(x.nome, 60), texto: textoLimpo(x.texto, 200),
      quando: Number(x.quando) || 0 }))
  ].sort((a, b) => b.quando - a.quando).slice(0, 10);
  return { pedidosNovos: pedidos.length, recadosNovos: recados.length,
    total: pedidos.length + recados.length, itens };
}

/* ---------- API do próprio painel: chaves e webhooks ----------
   Chaves do painel (para controle remoto) ficam em DATA_DIR/
   painel-api.json só com hash: o texto da chave aparece uma única
   vez, na criação. A chave que comanda o servidor da rádio nunca
   entra aqui nem sai para a tela. */
const EVENTOS_WEBHOOK = ["musica-tocou", "pedido-novo", "recado-novo"];
function lerApiPainel() {
  try {
    const d = JSON.parse(fs.readFileSync(API_FILE, "utf8"));
    return { chaves: Array.isArray(d.chaves) ? d.chaves : [],
      webhooks: Array.isArray(d.webhooks) ? d.webhooks : [] };
  } catch { return { chaves: [], webhooks: [] }; }
}
function salvarApiPainel(d) {
  const tmp = API_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
  fs.renameSync(tmp, API_FILE);
}
function chaveDoPedido(req) {
  const direta = String((req.headers && req.headers["x-ro2015-chave"]) || "").trim();
  if (direta) return direta;
  const auth = String((req.headers && req.headers.authorization) || "");
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}
function chaveValida(req) {
  const chave = chaveDoPedido(req);
  if (!chave) return null;
  const hash = hashToken(chave);
  const dados = lerApiPainel();
  const achada = dados.chaves.find(c => c.hash === hash && !c.revogadaEm);
  if (!achada) return null;
  achada.ultimoUso = new Date().toISOString();
  try { salvarApiPainel(dados); } catch {}
  return achada;
}
async function enviarWebhook(hook, evento, dadosEvento) {
  const corpo = { evento, radio: "Radiooliveira2015",
    quando: new Date().toISOString(), dados: dadosEvento || {} };
  try {
    const r = await fetch(hook.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "RO2015-Painel/1.0" },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(8000)
    });
    try { await r.body.cancel(); } catch {}
    return { ok: r.ok, status: r.status,
      texto: r.ok ? "O endereço respondeu " + r.status + " (recebeu o aviso)."
        : "O endereço respondeu com erro " + r.status + "." };
  } catch (e) {
    return { ok: false, status: null,
      texto: "Não consegui entregar o aviso: " +
        (e && e.name === "TimeoutError" ? "o endereço demorou demais para responder."
          : "o endereço não respondeu (confira se ele está certo e no ar).") };
  }
}
async function dispararWebhooks(evento, dadosEvento) {
  const dados = lerApiPainel();
  const alvos = dados.webhooks.filter(w => w.evento === evento);
  for (const hook of alvos) {
    const resultado = await enviarWebhook(hook, evento, dadosEvento);
    hook.ultimoEnvio = { quando: new Date().toISOString(), ok: resultado.ok,
      status: resultado.status, texto: resultado.texto };
  }
  if (alvos.length) { try { salvarApiPainel(dados); } catch {} }
  return alvos.length;
}
/* Vigia dos webhooks: a cada 30s confere pedidos/recados novos do
   site e a música que está tocando; se mudou, avisa os endereços
   cadastrados. Na primeira leitura ele só marca o ponto de partida
   (não dispara aviso do que já existia). Se o painel estiver fora do
   ar, o aviso daquele momento não sai — a tela diz isso. */
const vigiaWebhooks = { pronto: false, ultimoPedido: 0, ultimoRecado: 0, ultimaMusica: null, rodando: false };
async function passoWebhooks() {
  if (vigiaWebhooks.rodando) return;
  const dados = lerApiPainel();
  if (!dados.webhooks.length) { vigiaWebhooks.pronto = false; return; }
  vigiaWebhooks.rodando = true;
  try {
    const site = lerSiteDB();
    const pedidos = Array.isArray(site.pedidos) ? site.pedidos : [];
    const recados = Array.isArray(site.recados) ? site.recados : [];
    const maiorPedido = pedidos.reduce((m, x) => Math.max(m, Number(x && x.quando) || 0), 0);
    const maiorRecado = recados.reduce((m, x) => Math.max(m, Number(x && x.quando) || 0), 0);
    let musica = vigiaWebhooks.ultimaMusica, dadosMusica = null;
    try {
      const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
        { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const d = await r.json();
        const np = d && d.now_playing;
        if (np && np.song && np.song.title) {
          musica = (np.song.id || "") + "|" + np.song.title + "|" + (np.played_at || "");
          dadosMusica = { titulo: np.song.title, artista: np.song.artist || "",
            ouvintes: (d.listeners && d.listeners.current) || 0 };
        }
      }
    } catch {}
    if (!vigiaWebhooks.pronto) {
      vigiaWebhooks.ultimoPedido = maiorPedido;
      vigiaWebhooks.ultimoRecado = maiorRecado;
      vigiaWebhooks.ultimaMusica = musica;
      vigiaWebhooks.pronto = true;
      return;
    }
    for (const x of pedidos.filter(x => Number(x && x.quando) > vigiaWebhooks.ultimoPedido).slice(0, 5))
      await dispararWebhooks("pedido-novo",
        { nome: textoLimpo(x.nome, 60), pedido: textoLimpo(x.pedido, 200) });
    for (const x of recados.filter(x => Number(x && x.quando) > vigiaWebhooks.ultimoRecado).slice(0, 5))
      await dispararWebhooks("recado-novo",
        { nome: textoLimpo(x.nome, 60), texto: textoLimpo(x.texto, 300) });
    if (musica && musica !== vigiaWebhooks.ultimaMusica && dadosMusica)
      await dispararWebhooks("musica-tocou", dadosMusica);
    vigiaWebhooks.ultimoPedido = Math.max(vigiaWebhooks.ultimoPedido, maiorPedido);
    vigiaWebhooks.ultimoRecado = Math.max(vigiaWebhooks.ultimoRecado, maiorRecado);
    if (musica) vigiaWebhooks.ultimaMusica = musica;
  } catch {} finally { vigiaWebhooks.rodando = false; }
}
setInterval(passoWebhooks, 30000).unref();


/* ---------- Rodada C: utilitários seguros (link MP3, FTP, massa) ----------
   Link MP3 e FTP só falam com endereço público: nome que resolve para
   endereço interno/privado é recusado, redirecionamento é conferido de
   novo a cada passo e o download tem limite de tamanho e de tempo.
   Senha de FTP vive só no pedido: nunca é salva, registrada ou devolvida. */
function ipPrivado(ip) {
  let t = String(ip || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (t.startsWith("::ffff:")) t = t.slice(7);
  const m = t.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    return a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return t === "::1" || t === "::" || t.startsWith("fe8") || t.startsWith("fe9") ||
    t.startsWith("fea") || t.startsWith("feb") || t.startsWith("fc") || t.startsWith("fd");
}
async function conferirHostPublico(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal"))
    throw new Error("Esse endereço é interno e foi recusado por segurança. Use um endereço público da internet.");
  if (net.isIP(h)) {
    if (ipPrivado(h))
      throw new Error("Esse endereço é interno/privado e foi recusado por segurança. Use um endereço público da internet.");
    return [h];
  }
  let enderecos;
  try { enderecos = await dns.promises.lookup(h, { all: true }); }
  catch { throw new Error("Não achei esse servidor na internet. Confira o endereço digitado."); }
  if (!enderecos.length || enderecos.some(e => ipPrivado(e.address)))
    throw new Error("Esse endereço aponta para rede interna e foi recusado por segurança.");
  return enderecos.map(e => e.address);
}
async function lerRespostaLimitada(r, limite) {
  const declarado = Number(r.headers.get("content-length") || 0);
  if (declarado > limite) throw new Error("Arquivo maior que " + Math.round(limite / 1048576) + " MB. Não importei.");
  if (!r.body) { const b = Buffer.from(await r.arrayBuffer());
    if (b.length > limite) throw new Error("Arquivo maior que o limite. Não importei."); return b; }
  const leitor = r.body.getReader(); const partes = []; let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.length;
    if (total > limite) { try { await leitor.cancel(); } catch {}
      throw new Error("Arquivo maior que " + Math.round(limite / 1048576) + " MB. Não importei."); }
    partes.push(Buffer.from(value));
  }
  return Buffer.concat(partes);
}
async function baixarUrlPublica(urlTxt, limite) {
  let u = urlPublicaSegura(urlTxt);
  if (!u) throw new Error("Cole um link público começando com http:// ou https://. Endereço interno é recusado.");
  const controle = new AbortController();
  const relogio = setTimeout(() => controle.abort(), 60000);
  try {
    for (let passo = 0; passo <= 5; passo++) {
      await conferirHostPublico(u.hostname);
      const r = await fetch(u, { redirect: "manual", signal: controle.signal,
        headers: { "User-Agent": "RO2015-Painel/1.0" } });
      if ([301, 302, 303, 307, 308].includes(r.status)) {
        const destino = r.headers.get("location");
        try { await r.body.cancel(); } catch {}
        if (!destino || passo === 5) throw new Error("O link redirecionou demais e não entregou o arquivo.");
        const proxima = urlPublicaSegura(new URL(destino, u).toString());
        if (!proxima) throw new Error("O link tentou redirecionar para um endereço interno e foi recusado.");
        u = proxima; continue;
      }
      if (!r.ok) throw new Error("O link respondeu com erro " + r.status + ". Confira se o arquivo está no ar.");
      const buf = await lerRespostaLimitada(r, limite);
      return { buf, urlFinal: u };
    }
    throw new Error("O link redirecionou demais e não entregou o arquivo.");
  } catch (e) {
    if (e && e.name === "AbortError") throw new Error("O download demorou mais de 60 segundos e foi cancelado.");
    throw e;
  } finally { clearTimeout(relogio); }
}
function pastaSegura(v) {
  return textoLimpo(v, 160).replace(/\\/g, "/").split("/")
    .map(x => x.trim()).filter(x => x && x !== "." && x !== "..").join("/");
}
/* ---------- Limpar nomes das músicas (Artista - Música) ----------
   Só mexe nas tags artista/título, NUNCA renomeia o arquivo (não
   quebra playlist nem grade). Hora certa, vinhetas, comerciais e
   disparos ficam fora. Classifica em: seguro (alta confiança,
   aplica), conferir (média/baixa, só mostra) e já certo. Antes de
   aplicar guarda backup JSON em DATA_DIR para desfazer. */
const LIMPAR_NOMES_BACKUP = path.join(DATA_DIR, "limpar-nomes-backup.json");
function nomeLimpoBase(v) {
  return String(v || "").replace(/_+/g, " ").replace(/\s+/g, " ").trim();
}
function tituloCapitalizado(v) {
  const minusculas = new Set(["de","da","do","das","dos","e","em","a","o","as","os","ao","aos","na","no","nas","nos","pra","pro","com","sem","por","que"]);
  return nomeLimpoBase(v).toLowerCase().split(" ").map((p, i) =>
    (i > 0 && minusculas.has(p)) ? p : p.replace(/^(\W*)(\w)/, (m, a, c) => a + c.toUpperCase())
  ).join(" ");
}
function caixaArrumada(v) {
  const t = nomeLimpoBase(v);
  const letras = t.replace(/[^A-Za-zÀ-ÿ]/g, "");
  if (letras.length >= 3 && letras === letras.toUpperCase()) return tituloCapitalizado(t);
  return t;
}
function tirarNumeroFaixa(v) {
  /* Só tira com separador claro (01 - , 01. , 01) ): "24 Horas De
     Amor" e "126 Cabides" são nomes de verdade e ficam. */
  return nomeLimpoBase(v).replace(/^\d{1,3}\s*[-–—.)\]]\s+/, "").trim();
}
function ehSlug(v) {
  const t = String(v || "").trim();
  return /^[a-z0-9]+(-[a-z0-9]+){2,}$/i.test(t);
}
function deSlug(v) { return tituloCapitalizado(String(v || "").replace(/-/g, " ")); }
function arquivoExcluidoLimpeza(item) {
  const texto = (String(item.caminho || "") + " " + String(item.nome || "")).toLowerCase();
  return /(hora-certa|hora-\d|vinheta|comercia|disparo|spot|jingle)/.test(texto);
}
function nomeDoArquivo(item) {
  return String(item.nome || item.caminho || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "");
}
/* ---------- Recuperação dos "para conferir" ----------
   Só recupera quando a informação JÁ está escrita no nome do
   arquivo, na pasta ou na própria tag — nunca inventa nome, acento
   ou artista. Sem fonte clara, fica "conferir" sem sugestão e não
   é mexido. Exemplos que NÃO recuperam: arquivo "28 - Luan
   Estilizado" (só número + artista, sem o nome da música), pasta
   de gênero/grade ("SERTANEJOS 2024-2025") e slug de coletânea
   ("32-sertanejo-universitario-2025-as-mais-tocadas"). */
function normalizarComparacao(v) {
  return String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
const NOMES_GENERICOS = new Set(("sertanejo sertanejos pagode dance internacional musica musicas " +
  "coletanea hits sucesso sucessos radio mp3 audio faixa track desconhecido unknown " +
  "playlist album top varios artistas various artists radiooliveira2015").split(" "));
function ehGenerico(v) {
  const n = normalizarComparacao(v);
  if (!n) return true;
  if (NOMES_GENERICOS.has(n)) return true;
  /* Coletânea/grade: gênero + ano, "mais tocadas", "top 40" etc. */
  if (/\b(mais tocadas|coletanea|top \d+|sertanejo universitario|musicas de|ao vivo \d{4})\b/.test(n)) return true;
  if (/\b(19|20)\d{2}\b/.test(n) && /\b(sertanejo|pagode|dance|internacional|musica|hits|sucesso)\b/.test(n)) return true;
  return false;
}
function limparParteNome(v) {
  let t = nomeLimpoBase(v);
  t = t.replace(/\bMP3[ _-]?\d{2,3}K?\b/gi, " ").replace(/[ _-]\d{2,3}K$/i, "");
  t = tirarNumeroFaixa(t);
  return t.replace(/^[-–—\s]+|[-–—\s]+$/g, "").replace(/\s+/g, " ").trim();
}
function parteValida(v) {
  const t = limparParteNome(v);
  return t.length >= 2 && t.length <= 120 && /[A-Za-zÀ-ÿ]/.test(t) &&
    !/^\d+$/.test(t) && !ehGenerico(t);
}
function parteArrumada(v) {
  const t = limparParteNome(v);
  return ehSlug(t) ? deSlug(t) : caixaArrumada(t);
}
function pastaDoArquivo(item) {
  const partes = String(item.caminho || "").split("/").filter(Boolean);
  return partes.length >= 2 ? partes[partes.length - 2] : "";
}
function artistaDaPasta(item) {
  const pasta = pastaDoArquivo(item);
  /* Pasta "Artista - Álbum" é ambígua; pasta de gênero/ano também. */
  if (!pasta || /\s[-–—]\s/.test(pasta) || /\b(19|20)\d{2}\b/.test(pasta)) return "";
  return parteValida(pasta) ? parteArrumada(pasta) : "";
}
function candidatoValido(c) {
  return c && parteValida(c.artista) && parteValida(c.titulo) &&
    normalizarComparacao(c.artista) !== normalizarComparacao(c.titulo)
    ? { artista: parteArrumada(c.artista), titulo: parteArrumada(c.titulo) } : null;
}
function classificarLimpezaNome(item) {
  const artistaAntes = String(item.artista || "").trim();
  const tituloAntes = String(item.titulo || "").trim();
  const base = { id: item.id, arquivo: nomeDoArquivo(item), caminho: item.caminho || "",
    antes: { artista: artistaAntes, titulo: tituloAntes } };
  if (arquivoExcluidoLimpeza(item)) return { ...base, classe: "excluido", motivo: "hora certa/vinheta/comercial" };
  const artistaNumero = /^\d{1,3}[-–—.]?$/.test(artistaAntes);
  const artistaValido = artistaAntes && !artistaNumero && !ehSlug(artistaAntes) && !ehGenerico(artistaAntes);
  const tituloNorm = normalizarComparacao(tituloAntes);
  const confirma = c => c && tituloNorm &&
    (tituloNorm === normalizarComparacao(c.artista) || tituloNorm === normalizarComparacao(c.titulo));
  if (artistaValido && tituloAntes && !ehSlug(tituloAntes)) {
    const titulo = caixaArrumada(tirarNumeroFaixa(tituloAntes));
    const artista = caixaArrumada(artistaAntes);
    if (artista === artistaAntes && titulo === tituloAntes)
      return { ...base, classe: "certo", motivo: "já está Artista - Música" };
    return { ...base, classe: "seguro", motivo: "só arruma caixa/espaço/número de faixa",
      depois: { artista, titulo } };
  }
  /* 1) A própria tag do título já traz "Artista - Música". */
  if ((!artistaAntes || artistaNumero) && /\s[-–—]\s/.test(tituloAntes)) {
    const p = tituloAntes.split(/\s+[-–—]\s+/);
    const c = p.length === 2 && candidatoValido({ artista: p[0], titulo: p[1] });
    if (c) return { ...base, classe: "recuperado",
      motivo: "artista e música já estavam escritos no título", depois: c };
  }
  /* 2) Nome do arquivo "Artista - Música" (número de faixa antes pode).
     Com 3+ partes só vale se a tag confirmar uma das pontas, para
     não confundir "Artista - Álbum - Música" com o nome errado. */
  let doArquivo = nomeDoArquivo(item);
  if (artistaNumero) /* "08 Joana..." / "08 - Joana": o número é a faixa */
    doArquivo = doArquivo.replace(new RegExp("^" + artistaAntes.replace(/[-–—.]/g, "") + "\\s*[-–—.)\\]]?\\s+"), "");
  doArquivo = tirarNumeroFaixa(doArquivo);
  const partes = doArquivo.split(/\s+[-–—]\s+/).map(limparParteNome).filter(Boolean);
  if (partes.length === 2) {
    const c = candidatoValido({ artista: partes[0], titulo: partes[1] });
    if (c) return { ...base, classe: "recuperado",
      motivo: confirma(c) ? "recuperado do nome do arquivo e confirmado pela tag"
        : "recuperado do nome do arquivo (Artista - Música)", depois: c };
  } else if (partes.length >= 3) {
    const pontas = candidatoValido({ artista: partes[0], titulo: partes[partes.length - 1] });
    if (pontas && confirma(pontas))
      return { ...base, classe: "recuperado",
        motivo: "recuperado das pontas do nome do arquivo e confirmado pela tag", depois: pontas };
  }
  /* 3) Pasta com nome do artista + arquivo/título com a música. */
  const artistaPasta = artistaDaPasta(item);
  if (artistaPasta && (!artistaAntes || artistaNumero || ehSlug(artistaAntes))) {
    const tituloArquivo = partes.length === 1 ? partes[0] : "";
    const tituloFonte = tituloArquivo && parteValida(tituloArquivo) &&
        normalizarComparacao(tituloArquivo) !== normalizarComparacao(artistaPasta)
      ? tituloArquivo
      : (tituloAntes && !ehSlug(tituloAntes) && parteValida(tituloAntes) &&
         normalizarComparacao(tituloAntes) !== normalizarComparacao(artistaPasta) ? tituloAntes : "");
    const c = tituloFonte && candidatoValido({ artista: artistaPasta, titulo: tituloFonte });
    if (c) return { ...base, classe: "recuperado",
      motivo: "artista recuperado do nome da pasta", depois: c };
  }
  /* 4) Artista válido + título slug que não é coletânea: só troca
     hífen por espaço e arruma a caixa, sem inventar acento. */
  if (artistaValido && ehSlug(tituloAntes) && !ehGenerico(deSlug(tituloAntes))) {
    const c = candidatoValido({ artista: artistaAntes, titulo: deSlug(tituloAntes) });
    if (c) return { ...base, classe: "recuperado",
      motivo: "título grudado com hífens, separado sem inventar nada", depois: c };
  }
  return { ...base, classe: "conferir",
    motivo: artistaNumero ? "artista é número e nem o arquivo nem a pasta dizem artista e música" :
      (!tituloAntes ? "sem título na tag e sem nome claro no arquivo" : "sem artista na tag e sem nome claro no arquivo/pasta"),
    depois: null };
}
async function varrerBibliotecaLimpeza() {
  const { pastas, completa } = await listarPastasBiblioteca();
  const vistos = new Map();
  for (let i = 0; i < pastas.length; i += 3) {
    const lote = await Promise.all(pastas.slice(i, i + 3).map(async pasta => {
      const d = await azura("GET", S + "/files/list" +
        (pasta ? "?currentDirectory=" + encodeURIComponent(pasta) : ""));
      const brutos = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
      return brutos.filter(x => x && !x.is_dir && x.type !== "directory").map(x => {
        const m = x.media || x;
        return { id: Number(m.id || x.id), caminho: x.path || m.path || x.name || "",
          nome: x.name || m.path || "", titulo: m.title || "", artista: m.artist || "" };
      }).filter(x => x.id);
    }));
    for (const parte of lote) for (const item of parte)
      if (!vistos.has(item.id)) vistos.set(item.id, item);
  }
  return { itens: [...vistos.values()], completa };
}
function previaLimpezaNomes(itens) {
  const classificados = itens.map(classificarLimpezaNome);
  const contar = c => classificados.filter(x => x.classe === c).length;
  return { classificados,
    resumo: { total: classificados.length, seguro: contar("seguro"),
      recuperado: contar("recuperado"), conferir: contar("conferir"),
      certo: contar("certo"), excluido: contar("excluido") } };
}

async function aplicarMetadados(id, campos) {
  const atual = await azura("GET", S + "/file/" + id);
  const corpo = {};
  for (const campo of ["title", "artist", "album", "genre", "isrc", "lyrics", "playlists", "art"])
    if (atual && atual[campo] !== undefined) corpo[campo] = atual[campo];
  Object.assign(corpo, campos);
  await azura("PUT", S + "/file/" + id, corpo);
  return azura("GET", S + "/file/" + id).catch(() => corpo);
}

/* Cliente FTP simples (modo passivo), só para testar/listar/baixar do
   servidor que o Alex indicar. Sem biblioteca externa. */
function ftpSessao(opcoes) {
  const servidor = textoLimpo(opcoes.servidor, 200);
  const porta = Number(opcoes.porta) || 21;
  const usuario = textoLimpo(opcoes.usuario, 120) || "anonymous";
  const senha = String(opcoes.senha || "");
  const pasta = textoLimpo(opcoes.pasta, 300);
  const limparErro = msg => {
    let t = String(msg || "Não consegui falar com o FTP.");
    if (senha) t = t.split(senha).join("••••");
    return new Error(t);
  };
  let sock = null, resto = "", espera = null, fechado = false;
  const filaLinhas = [];
  function entregarLinhas() {
    let idx;
    while ((idx = resto.indexOf("\n")) >= 0) {
      filaLinhas.push(resto.slice(0, idx).replace(/\r$/, ""));
      resto = resto.slice(idx + 1);
    }
    if (espera && filaLinhas.length) { const e = espera; espera = null; e(); }
  }
  function proximaLinha(timeoutMs) {
    return new Promise((resolve, reject) => {
      const tentar = () => {
        if (filaLinhas.length) { clearTimeout(relogio); resolve(filaLinhas.shift()); return; }
        if (fechado) { clearTimeout(relogio); reject(limparErro("O FTP fechou a conexão.")); return; }
        espera = tentar;
      };
      const relogio = setTimeout(() => { espera = null;
        reject(limparErro("O FTP demorou demais para responder (tempo esgotado).")); }, timeoutMs || 10000);
      tentar();
    });
  }
  async function lerResposta() {
    const primeira = await proximaLinha(10000);
    const codigo = Number(primeira.slice(0, 3)) || 0;
    const linhas = [primeira];
    if (primeira[3] === "-") {
      for (;;) {
        const l = await proximaLinha(10000);
        linhas.push(l);
        if (Number(l.slice(0, 3)) === codigo && l[3] === " ") break;
      }
    }
    return { codigo, texto: linhas.join(" ") };
  }
  async function comando(cmd, codigosOk) {
    sock.write(cmd + "\r\n");
    const r = await lerResposta();
    if (codigosOk && !codigosOk.includes(r.codigo))
      throw limparErro("O FTP respondeu " + r.codigo + ": " +
        r.texto.replace(/^\d{3}[ -]?/, "").slice(0, 180));
    return r;
  }
  async function abrirDados() {
    const r = await comando("PASV", [227]);
    const m = r.texto.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
    if (!m) throw limparErro("O FTP não aceitou o modo passivo de transferência.");
    const portaDados = Number(m[5]) * 256 + Number(m[6]);
    /* Conecta no mesmo servidor indicado (não no IP que ele anunciar),
       para nunca ser desviado para endereço interno. */
    return new Promise((resolve, reject) => {
      const dados = net.connect({ host: servidor, port: portaDados });
      const relogio = setTimeout(() => { dados.destroy();
        reject(limparErro("A conexão de dados do FTP demorou demais.")); }, 10000);
      dados.once("connect", () => { clearTimeout(relogio); resolve(dados); });
      dados.once("error", () => { clearTimeout(relogio);
        reject(limparErro("Não consegui abrir a conexão de dados do FTP. Confira porta e firewall do servidor de origem.")); });
    });
  }
  async function transferir(cmd, limite) {
    const dados = await abrirDados();
    const partes = []; let total = 0, estourou = false;
    const fim = new Promise((resolve, reject) => {
      dados.on("data", c => { total += c.length;
        if (total > limite) { estourou = true; dados.destroy(); }
        else partes.push(c); });
      dados.on("end", resolve); dados.on("close", resolve);
      dados.on("error", () => resolve());
      setTimeout(() => { dados.destroy(); resolve(); }, 60000).unref();
    });
    const r = await comando(cmd, [150, 125]);
    await fim;
    const fimCmd = await lerResposta().catch(() => ({ codigo: 226 }));
    if (estourou) throw limparErro("Arquivo maior que " + Math.round(limite / 1048576) + " MB. Não importei.");
    if (fimCmd.codigo >= 400) throw limparErro("O FTP não completou a transferência (resposta " + fimCmd.codigo + ").");
    return Buffer.concat(partes);
  }
  return {
    async conectar() {
      if (!servidor) throw limparErro("Preencha o endereço do servidor FTP de origem.");
      if (!Number.isInteger(porta) || porta < 1 || porta > 65535)
        throw limparErro("Confira a porta do FTP (normalmente 21).");
      await conferirHostPublico(servidor);
      await new Promise((resolve, reject) => {
        sock = net.connect({ host: servidor, port: porta });
        const relogio = setTimeout(() => { sock.destroy();
          reject(limparErro("Não consegui conectar no FTP: tempo esgotado. Confira servidor e porta.")); }, 10000);
        sock.once("connect", () => { clearTimeout(relogio); resolve(); });
        sock.once("error", () => { clearTimeout(relogio);
          reject(limparErro("Não consegui conectar no FTP. Confira servidor, porta e se ele está no ar.")); });
        sock.on("data", c => { resto += c.toString("utf8"); entregarLinhas(); });
        sock.on("close", () => { fechado = true; entregarLinhas(); });
        sock.on("error", () => {});
      });
      const saudacao = await lerResposta();
      if (saudacao.codigo !== 220)
        throw limparErro("Esse endereço respondeu, mas não parece um FTP (resposta " + saudacao.codigo + ").");
      const u = await comando("USER " + usuario, [230, 331]);
      if (u.codigo === 331) await comando("PASS " + senha, [230]);
      await comando("TYPE I", [200]).catch(() => {});
      if (pasta) await comando("CWD " + pasta, [250]);
    },
    async listar() {
      const buf = await transferir("LIST", 2 * 1024 * 1024);
      const itens = [];
      for (const linha of buf.toString("utf8").split(/\r?\n/)) {
        const t = linha.trim(); if (!t) continue;
        let nome = null, ehPasta = false, tamanho = null;
        const unix = t.match(/^([d-])[rwx-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\w{3}\s+\d+\s+[\d:]+\s+(.+)$/);
        const win = t.match(/^\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}[AP]M\s+(<DIR>|\d+)\s+(.+)$/i);
        if (unix) { ehPasta = unix[1] === "d"; tamanho = Number(unix[2]); nome = unix[3]; }
        else if (win) { ehPasta = /<DIR>/i.test(win[1]); tamanho = ehPasta ? null : Number(win[1]); nome = win[2]; }
        else continue;
        nome = nome.trim();
        if (!nome || nome === "." || nome === "..") continue;
        itens.push({ nome, pasta: ehPasta, tamanho,
          audio: !ehPasta && /\.(mp3|m4a|aac|ogg|flac|wav)$/i.test(nome) });
      }
      return itens.slice(0, 500);
    },
    async baixar(nome, limite) {
      const limpo = String(nome || "").replace(/\\/g, "/");
      if (!limpo || limpo.split("/").some(x => x === "..") || /[\r\n]/.test(limpo))
        throw limparErro("Nome de arquivo inválido para importar.");
      return transferir("RETR " + limpo, limite);
    },
    fechar() { try { if (sock) { sock.write("QUIT\r\n"); sock.destroy(); } } catch {} }
  };
}

/* ---------- Baixar músicas (busca licenciada + link direto) ----------
   Como no XCast, o Alex procura e importa para a biblioteca escolhendo
   pasta e playlist. A busca só traz fonte pública/licenciada para uso
   comercial (Openverse: Jamendo/Wikimedia/Freesound; Internet Archive
   com CC BY/BY-SA/BY-ND, CC0 ou domínio público). Link direto é o
   arquivo que o próprio Alex fornece. YouTube/Spotify/SoundCloud
   (página) nunca viram download aqui — ele já recusou baixar áudio
   do YouTube. Nada toca sozinho: importar só grava na biblioteca e,
   se ele escolher, atribui à playlist; a grade continua igual. */
function licencaBuscaPermitida(licenca, licencaUrl) {
  const codigo = String(licenca || "").toLowerCase().trim();
  if (["cc0", "pdm", "by", "by-sa", "by-nd"].includes(codigo)) return true;
  if (codigo) return false;
  return licencaExternaPermitida(licencaUrl);
}
function nomeArquivoMusica(artista, titulo, ext) {
  const limpar = v => textoLimpo(v, 90)
    .replace(/[<>:\"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ").replace(/^\.+|\.+$/g, "").trim();
  const a = limpar(artista), t = limpar(titulo);
  const base = (a && t ? a + " - " + t : (t || a || "musica-importada")).slice(0, 150).trim();
  const e = /^(mp3|m4a|aac|ogg|flac|wav)$/.test(String(ext || "").toLowerCase())
    ? String(ext).toLowerCase() : "mp3";
  return base + "." + e;
}
function extensaoAudioDeUrl(u, tipo) {
  const t = String(tipo || "").toLowerCase().replace(/^\./, "");
  if (/^(mp3|m4a|aac|ogg|flac|wav)$/.test(t)) return t;
  try {
    const url = new URL(u);
    const m = url.pathname.match(/\.(mp3|m4a|aac|ogg|flac|wav)$/i);
    if (m) return m[1].toLowerCase();
    if (/format=mp3/i.test(url.search)) return "mp3";
  } catch {}
  return null;
}
function audioImportadoValido(buf, ext) {
  if (!buf || buf.length < 50 * 1024) return false;
  if (ext === "wav") return buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WAVE";
  if (ext === "aac") return buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0;
  if (ext === "mp3") return buf.toString("ascii", 0, 3) === "ID3" ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  if (ext === "ogg") return buf.toString("ascii", 0, 4) === "OggS";
  if (ext === "flac") return buf.toString("ascii", 0, 4) === "fLaC";
  if (ext === "m4a") return buf.toString("ascii", 4, 8) === "ftyp";
  return false;
}
function variantesBuscaMusicas(termo) {
  const semAcento = termo.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return [...new Set([termo, semAcento].map(v => v.trim()).filter(Boolean))];
}
function itemBuscaMusica(x) {
  return { ...x, previewUrl: x.previewUrl || x.url };
}
async function buscarOpenverseMusicas(termo) {
  const pedidos = [];
  for (const variante of variantesBuscaMusicas(termo))
    for (let pagina = 1; pagina <= 4; pagina++) {
      const url = new URL("https://api.openverse.org/v1/audio/");
      url.searchParams.set("q", variante);
      url.searchParams.set("license_type", "commercial");
      url.searchParams.set("page_size", "50");
      url.searchParams.set("page", String(pagina));
      pedidos.push(fetchJsonExterno(url.toString()).catch(() => null));
    }
  const paginas = await Promise.all(pedidos);
  const itens = [];
  for (const dados of paginas)
    for (const x of (Array.isArray(dados && dados.results) ? dados.results : [])) {
      if (!x || !x.url || !licencaBuscaPermitida(x.license, x.license_url)) continue;
      const ext = extensaoAudioDeUrl(x.url, x.filetype);
      const duracao = Number(x.duration) ? Math.round(Number(x.duration) / 1000) : null;
      const tamanho = Number(x.filesize) || null;
      if (!ext || (duracao && (duracao < 30 || duracao > 1200)) ||
          (tamanho && tamanho > MAX_UPLOAD)) continue;
      itens.push(itemBuscaMusica({ titulo: textoLimpo(x.title, 200) || "Sem título",
        artista: textoLimpo(x.creator, 200) || "Artista não informado",
        url: String(x.url), pagina: textoLimpo(x.foreign_landing_url, 500),
        fonte: textoLimpo(x.source || x.provider, 80) || "Openverse",
        licenca: textoLimpo(x.license, 40).toUpperCase(),
        licencaUrl: textoLimpo(x.license_url, 500), duracao, tamanho, extensao: ext }));
    }
  return itens;
}
async function buscarArchiveMusicas(termo) {
  const consultas = [];
  for (const v of variantesBuscaMusicas(termo)) {
    consultas.push("(" + v + ") AND mediatype:audio");
    consultas.push('creator:("' + v.replace(/"/g, "") + '") AND mediatype:audio');
    consultas.push('title:("' + v.replace(/"/g, "") + '") AND mediatype:audio');
  }
  const buscas = await Promise.all([...new Set(consultas)].map(async q => {
    const url = new URL("https://archive.org/advancedsearch.php");
    url.searchParams.set("q", q);
    for (const campo of ["identifier", "title", "creator", "licenseurl"])
      url.searchParams.append("fl[]", campo);
    url.searchParams.set("rows", "50");
    url.searchParams.set("output", "json");
    return fetchJsonExterno(url.toString()).catch(() => null);
  }));
  const docsMap = new Map();
  for (const busca of buscas)
    for (const d of ((busca && busca.response && busca.response.docs) || []))
      if (d && /^[A-Za-z0-9._-]+$/.test(String(d.identifier || "")) &&
          licencaExternaPermitida(d.licenseurl)) docsMap.set(d.identifier, d);
  const docs = [...docsMap.values()].slice(0, 30);
  const metas = await Promise.all(docs.map(async doc => {
    try { return { doc, meta: await fetchJsonExterno(
      "https://archive.org/metadata/" + encodeURIComponent(doc.identifier)) }; }
    catch { return null; }
  }));
  const itens = [];
  for (const entrada of metas) {
    if (!entrada) continue;
    const { doc, meta } = entrada, dados = (meta && meta.metadata) || {};
    if (!licencaExternaPermitida(dados.licenseurl || doc.licenseurl)) continue;
    const artista = textoLimpo(Array.isArray(dados.creator)
      ? dados.creator.join(", ") : (dados.creator || doc.creator), 200) || "Artista não informado";
    const tituloDoc = textoLimpo(dados.title || doc.title, 200) || "Sem título";
    const arquivos = (Array.isArray(meta.files) ? meta.files : [])
      .map(f => ({ nome: String((f && f.name) || ""), tamanho: Number(f && f.size) || 0,
        titulo: textoLimpo(f && f.title, 200),
        duracao: duracaoExternaSegundos(f && f.length) }))
      .filter(f => /\.(mp3|ogg|flac|m4a)$/i.test(f.nome) &&
        f.tamanho >= 100 * 1024 && f.tamanho <= MAX_UPLOAD &&
        (!f.duracao || (f.duracao >= 30 && f.duracao <= 1200)))
      .sort((x, y) => (/\.mp3$/i.test(y.nome) ? 1 : 0) - (/\.mp3$/i.test(x.nome) ? 1 : 0));
    /* Álbum inteiro: cada faixa vira um resultado, não só a primeira. */
    const vistosArquivo = new Set();
    for (const arq of arquivos) {
      const base = arq.nome.split("/").pop().replace(/\.[a-z0-9]+$/i, "");
      const titulo = arq.titulo || (arquivos.length > 1
        ? textoLimpo(base.replace(/^\d+[\s._-]+/, "").replace(/[_]+/g, " "), 200) || tituloDoc
        : tituloDoc);
      const chave = normalizarPedido(titulo);
      if (vistosArquivo.has(chave)) continue;
      vistosArquivo.add(chave);
      itens.push(itemBuscaMusica({ titulo, artista,
        url: "https://archive.org/download/" + encodeURIComponent(doc.identifier) + "/" +
          arq.nome.split("/").map(encodeURIComponent).join("/"),
        pagina: "https://archive.org/details/" + encodeURIComponent(doc.identifier),
        fonte: "Internet Archive", licenca: "CC / domínio público",
        licencaUrl: textoLimpo(dados.licenseurl || doc.licenseurl, 500),
        duracao: arq.duracao, tamanho: arq.tamanho,
        extensao: arq.nome.split(".").pop().toLowerCase() }));
      if (vistosArquivo.size >= 12) break;
    }
  }
  return itens;
}
function codigoLicencaCommons(texto) {
  const t = String(texto || "").toLowerCase();
  if (/cc0|public domain|domínio público/.test(t)) return "cc0";
  if (/cc by-sa|creative commons attribution-share/.test(t)) return "by-sa";
  if (/cc by-nd|attribution-noderiv/.test(t)) return "by-nd";
  if (/cc by\b|creative commons attribution/.test(t)) return "by";
  return "";
}
async function buscarWikimediaMusicas(termo) {
  const pedidos = variantesBuscaMusicas(termo).map(async variante => {
    const url = new URL("https://commons.wikimedia.org/w/api.php");
    url.searchParams.set("action", "query");
    url.searchParams.set("format", "json");
    url.searchParams.set("generator", "search");
    url.searchParams.set("gsrsearch", "filetype:audio " + variante);
    url.searchParams.set("gsrnamespace", "6");
    url.searchParams.set("gsrlimit", "50");
    url.searchParams.set("prop", "imageinfo");
    url.searchParams.set("iiprop", "url|size|mime|extmetadata");
    url.searchParams.set("iiurlwidth", "0");
    return fetchJsonExterno(url.toString()).catch(() => null);
  });
  const respostas = await Promise.all(pedidos), itens = [];
  for (const dados of respostas) {
    const paginas = Object.values((dados && dados.query && dados.query.pages) || {});
    for (const pagina of paginas) {
      const info = pagina && pagina.imageinfo && pagina.imageinfo[0];
      if (!info || !info.url) continue;
      const meta = info.extmetadata || {};
      const licencaTexto = (meta.LicenseShortName && meta.LicenseShortName.value) || "";
      const codigo = codigoLicencaCommons(licencaTexto);
      if (!codigo) continue;
      const ext = extensaoAudioDeUrl(info.url, String(info.mime || "").split("/").pop());
      const tamanho = Number(info.size) || null;
      if (!ext || (tamanho && tamanho > MAX_UPLOAD)) continue;
      const artista = textoLimpo(String((meta.Artist && meta.Artist.value) || "")
        .replace(/<[^>]+>/g, " "), 200) || "Wikimedia Commons";
      const titulo = textoLimpo(String(pagina.title || "").replace(/^File:/i, "")
        .replace(/\.[a-z0-9]+$/i, "").replace(/[_]+/g, " "), 200) || "Sem título";
      itens.push(itemBuscaMusica({ titulo, artista, url: String(info.url),
        pagina: textoLimpo(info.descriptionurl, 500), fonte: "Wikimedia Commons",
        licenca: codigo.toUpperCase(),
        licencaUrl: textoLimpo((meta.LicenseUrl && meta.LicenseUrl.value) || "", 500),
        duracao: null, tamanho, extensao: ext }));
    }
  }
  return itens;
}
async function buscarMusicasLicenciadas(termoBruto) {
  const termo = textoLimpo(termoBruto, 120);
  if (termo.length < 2) {
    const e = new Error("Escreva o cantor ou o nome da música para procurar.");
    e.status = 400; throw e;
  }
  const resultados = await Promise.allSettled([
    buscarOpenverseMusicas(termo), buscarArchiveMusicas(termo),
    buscarWikimediaMusicas(termo)]);
  const vistos = new Set(), itens = [];
  for (const r of resultados) {
    if (r.status !== "fulfilled") continue;
    for (const item of r.value) {
      const chave = normalizarPedido(item.artista + " " + item.titulo);
      if (vistos.has(chave)) continue;
      vistos.add(chave); itens.push(item);
    }
  }
  const alvo = normalizarPedido(termo);
  const pontos = i => {
    const artista = normalizarPedido(i.artista), titulo = normalizarPedido(i.titulo);
    return (artista === alvo ? 4 : artista.includes(alvo) ? 3 : 0) +
      (titulo === alvo ? 4 : titulo.includes(alvo) ? 2 : 0);
  };
  itens.sort((a, b) => pontos(b) - pontos(a));
  const erros = resultados.filter(r => r.status === "rejected")
    .map(r => r.reason && r.reason.message).filter(Boolean);
  if (!itens.length && erros.length === resultados.length) {
    const e = new Error("Não consegui falar com as fontes de músicas agora. Tente de novo em instantes.");
    e.status = 502; throw e;
  }
  return { termo, itens: itens.slice(0, 80), totalEncontrado: itens.length,
    fontesComErro: erros.length };
}
async function importarAudioUrl(opcoes) {
  const u = urlPublicaSegura(opcoes && opcoes.url);
  if (!u) {
    const e = new Error("Cole um link público começando com http:// ou https://.");
    e.status = 400; throw e;
  }
  const host = u.hostname.toLowerCase();
  if (/(^|\.)(youtube\.com|youtu\.be|spotify\.com|soundcloud\.com)$/.test(host)) {
    const e = new Error("Esse link é de página de vídeo/streaming e não entrega o arquivo. Use a busca de músicas licenciadas ou cole o link direto do MP3 seu/liberado.");
    e.status = 400; throw e;
  }
  const titulo = textoLimpo(opcoes.titulo, 200);
  const artista = textoLimpo(opcoes.artista, 200);
  const pasta = pastaSegura(opcoes.pasta);
  const playlistId = Number(opcoes.playlistId) || null;
  let playlist = null;
  if (playlistId) {
    playlist = (await listarPlaylists()).find(p => Number(p.id) === playlistId) || null;
    if (!playlist) {
      const e = new Error("Não achei essa playlist no servidor. Atualize a lista e escolha de novo.");
      e.status = 404; throw e;
    }
    if (RE_HORA_CERTA.test(String(playlist.name || "")) ||
        /^(vinhetas|disparos de texto)$/i.test(String(playlist.name || "").trim())) {
      const e = new Error("Essa playlist é de hora certa/vinheta/disparo. Escolha uma playlist de música.");
      e.status = 400; throw e;
    }
  }
  const extUrl = extensaoAudioDeUrl(u.toString(), opcoes.extensao);
  if (!extUrl) {
    const e = new Error("Cole o link direto de um arquivo de áudio terminando em .mp3, .m4a, .aac, .ogg, .flac ou .wav.");
    e.status = 400; throw e;
  }
  const baixado = await baixarUrlPublica(u.toString(), MAX_UPLOAD);
  const ext = extensaoAudioDeUrl(baixado.urlFinal.toString(), extUrl) || extUrl;
  if (!audioImportadoValido(baixado.buf, ext)) {
    const e = new Error("O link não entregou um áudio válido (veio vazio, página ou arquivo quebrado). Nada foi importado.");
    e.status = 400; throw e;
  }
  let nome;
  if (titulo || artista) nome = nomeArquivoMusica(artista, titulo, ext);
  else {
    try { nome = path.basename(decodeURIComponent(baixado.urlFinal.pathname)) || ""; } catch { nome = ""; }
    nome = nome.replace(/[\u0000-\u001f\/\\<>:"|?*]/g, "_").slice(0, 160);
    if (!nome || !new RegExp("\\." + ext + "$", "i").test(nome))
      nome = nomeArquivoMusica("", nome.replace(/\.[a-z0-9]+$/i, "") || "musica-importada", ext);
  }
  const destino = pasta ? pasta + "/" + nome : nome;
  const existentes = await listarArquivosPasta(pasta).catch(() => []);
  let arquivo = existentes.find(i => i.caminho === destino) || null;
  let jaExistia = !!arquivo;
  if (!arquivo) {
    const enviado = await azura("POST", S + "/files",
      { path: destino, file: baixado.buf.toString("base64") });
    const id = Number(enviado && (enviado.id || (enviado.media && enviado.media.id))) || null;
    arquivo = id ? { id, nome, caminho: destino, playlists: null }
      : (await listarArquivosPasta(pasta)).find(i => i.nome === nome) || null;
    if (!arquivo || !arquivo.id)
      throw new Error("O arquivo foi enviado, mas não achei ele no servidor para conferir. Atualize Gerenciar Músicas e confira a pasta.");
  }
  const avisos = [];
  if (titulo || artista) {
    try {
      const campos = {};
      if (titulo) campos.title = titulo;
      if (artista) campos.artist = artista;
      const conferido = await aplicarMetadados(arquivo.id, campos);
      if (titulo && String(conferido.title || "") !== titulo) avisos.push("o título não conferiu no servidor");
      if (artista && String(conferido.artist || "") !== artista) avisos.push("o artista não conferiu no servidor");
    } catch (e) { avisos.push("título/artista não salvaram: " + e.message); }
  }
  let playlistResultado = null;
  if (playlist) {
    playlistResultado = await atribuirArquivosPlaylist(
      [{ id: arquivo.id, nome, playlists: arquivo.playlists }], playlistId);
    if (playlistResultado.falhas.length)
      avisos.push("não entrou na playlist: " + playlistResultado.falhas[0].erro);
  }
  invalidarCacheBiblioteca();
  const rotulo = artista && titulo ? artista + " - " + titulo : nome;
  logPainel("Música importada (" + (textoLimpo(opcoes.fonte, 80) || "link direto") + "): " +
    rotulo + " → " + destino + (playlist ? " + playlist " + playlist.name : "") + ".");
  return { ok: true, jaExistia, arquivo: { id: arquivo.id, nome, caminho: destino },
    titulo, artista, pasta, playlist: playlist ? { id: playlistId, nome: playlist.name } : null,
    avisos,
    mensagem: (jaExistia ? "Essa música já estava na biblioteca" : "Tudo certo! \"" + rotulo + "\" entrou na sua biblioteca") +
      (pasta ? " na pasta \"" + pasta + "\"" : "") +
      (playlist ? " e na playlist \"" + playlist.name + "\"" : ". Coloque numa playlist para tocar") + "." +
      (avisos.length ? " Atenção: " + avisos.join("; ") + "." : "") };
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
    criarSessao(req, res, b.lembrar === true);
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
    criarSessao(req, res, b.lembrar === true);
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
    salvarRegistroSessoes({ sessoes: {} });
    criarSessao(req, res, b.lembrar === true);
    return json(res, 200, { ok: true, mensagem: "Senha trocada. Você já está dentro do painel." });
  }

  if (rota === "/painel/api/sair" && req.method === "POST") {
    apagarSessao(hashDaSessao(req));
    res.setHeader("Set-Cookie", "painel_sessao=; HttpOnly; Path=/painel; Max-Age=0");
    return json(res, 200, { ok: true });
  }

  /* Now playing é público no servidor; passa pelo proxy sem chave */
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

  /* Convidado da sala: entra com o código do convite (sem senha do painel).
     O console testa o microfone e ouve a rádio; falar no ar continua pelo
     locutor/programa dele — não fingimos transmissão pelo navegador. */
  if (rota === "/painel/api/sala-convidados/entrar" && req.method === "POST") {
    const b = await lerJSON(req);
    const dados = lerStreaming();
    const codigo = String(b.codigo || "").trim().toUpperCase();
    if (!dados.sala.codigo || codigo !== dados.sala.codigo)
      return json(res, 403, { erro: "Código do convite errado ou sala fechada. Peça um link novo para o Alex." });
    const nome = textoLimpo(b.nome, 60) || "Convidado";
    dados.sala.entradas = (dados.sala.entradas || 0) + 1;
    dados.sala.eventos = [{ quando: new Date().toISOString(), texto: nome + " entrou na sala" },
      ...(dados.sala.eventos || [])].slice(0, 50);
    salvarStreaming(dados);
    return json(res, 200, { ok: true, nome, limite: dados.sala.limite || 10,
      mensagem: "Você entrou na sala da Radiooliveira2015." });
  }
  /* Curtir/não curtir/compartilhar do player público (Analytics real) */
  if (rota === "/painel/api/reacao" && req.method === "POST") {
    const b = await lerJSON(req);
    const tipo = ["curtida", "naoCurtida", "compartilhamento"].includes(b.tipo) ? b.tipo : null;
    if (!tipo) return json(res, 400, { erro: "Reação desconhecida." });
    const musica = textoLimpo(b.musica, 160) || "Sem música identificada";
    const dados = lerStreaming();
    const atual = dados.reacoes[musica] || { curtidas: 0, naoCurtidas: 0, compartilhamentos: 0 };
    if (tipo === "curtida") atual.curtidas++;
    else if (tipo === "naoCurtida") atual.naoCurtidas++;
    else atual.compartilhamentos++;
    dados.reacoes[musica] = atual;
    salvarStreaming(dados);
    return json(res, 200, { ok: true, reacoes: atual });
  }

  /* Chat real simples: ouvinte escreve pelo widget/site, Alex responde
     no painel. Conversa guardada no servidor do painel. */
  if (rota === "/painel/api/chat/enviar" && req.method === "POST") {
    const b = await lerJSON(req);
    const nome = textoLimpo(b.nome, 60), texto = textoLimpo(b.texto, 500);
    if (!nome || !texto) return json(res, 400, { erro: "Escreva seu nome e a mensagem." });
    const dados = lerStreaming();
    let conversa = dados.chat.find(c => c.id === b.conversaId);
    if (!conversa) {
      conversa = { id: novoId(), nome, estado: "espera", mensagens: [], criadoEm: new Date().toISOString() };
      dados.chat.unshift(conversa);
    }
    conversa.nome = nome;
    conversa.estado = conversa.estado === "aberta" ? "aberta" : "espera";
    conversa.mensagens.push({ de: "ouvinte", texto, quando: new Date().toISOString() });
    conversa.mensagens = conversa.mensagens.slice(-100);
    dados.chat = dados.chat.slice(0, 100);
    salvarStreaming(dados);
    return json(res, 201, { ok: true, conversaId: conversa.id,
      mensagem: "Mensagem enviada! A rádio responde aqui mesmo." });
  }
  if (rota === "/painel/api/chat/ler" && req.method === "GET") {
    const dados = lerStreaming();
    const conversa = dados.chat.find(c => c.id === url.searchParams.get("conversaId"));
    if (!conversa) return json(res, 404, { erro: "Conversa não encontrada." });
    return json(res, 200, { conversa: { id: conversa.id, nome: conversa.nome,
      estado: conversa.estado, mensagens: conversa.mensagens } });
  }


  /* Controle remoto com chave do painel (ou sessão logada): endpoints
     reais e enxutos para outro programa seu comandar a rádio. Sem
     chave válida e sem login: 401. */
  if (rota.startsWith("/painel/api/remoto/")) {
    if (!sessaoValida(req) && !chaveValida(req))
      return json(res, 401, { erro: "Chave do painel inválida ou revogada. Gere uma chave em Painel de Controle → API → Chaves." });
    try {
      if (rota === "/painel/api/remoto/agora" && req.method === "GET") {
        const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
          { signal: AbortSignal.timeout(15000) });
        if (!r.ok) return json(res, 502, { erro: "O servidor da rádio não respondeu agora (" + r.status + ")." });
        const d = await r.json();
        const np = d && d.now_playing;
        return json(res, 200, { ok: true, noAr: d.is_online !== false,
          ouvintes: (d.listeners && d.listeners.current) || 0,
          tocando: np && np.song ? { titulo: np.song.title || "", artista: np.song.artist || "" } : null,
          proxima: d.playing_next && d.playing_next.song
            ? { titulo: d.playing_next.song.title || "", artista: d.playing_next.song.artist || "" } : null });
      }
      if (rota === "/painel/api/remoto/pular" && req.method === "POST") {
        await azura("POST", S + "/backend/skip");
        logPainel("Música pulada pelo controle remoto (chave do painel).");
        return json(res, 200, { ok: true, mensagem: "Música pulada." });
      }
      if (rota === "/painel/api/remoto/avisos" && req.method === "GET")
        return json(res, 200, Object.assign({ ok: true }, resumoAvisos()));
      return json(res, 404, { erro: "Endpoint de controle remoto não encontrado. Use /agora, /pular ou /avisos." });
    } catch (err) {
      return json(res, err.status || 500, { erro: err.message || "Erro inesperado." });
    }
  }

  /* Daqui pra baixo: só logado */
  if (!sessaoValida(req)) return json(res, 401, { erro: "Entre no painel para usar esta função." });

  try {

    /* ===== Aparelhos conectados, sino, chaves e webhooks ===== */
    if (rota === "/painel/api/sessoes" && req.method === "GET") {
      const meuHash = hashDaSessao(req);
      const reg = lerRegistroSessoes();
      let mudou = false;
      const lista = [];
      for (const [hash, sessao] of Object.entries(db.sessoes)) {
        if (Date.now() >= sessaoExpira(sessao)) {
          delete db.sessoes[hash];
          if (reg.sessoes[hash]) delete reg.sessoes[hash];
          mudou = true;
          continue;
        }
        if (!reg.sessoes[hash]) {
          registrarSessao(req, hash, sessao.criado);
          Object.assign(reg, lerRegistroSessoes());
        }
        const r = reg.sessoes[hash];
        if (r) lista.push({ id: r.id, aparelho: r.aparelho, navegador: r.navegador,
          ip: r.ip || "", primeiroAcesso: r.primeiroAcesso,
          ultimoAcesso: r.ultimoAcesso, esteAparelho: hash === meuHash });
      }
      if (mudou) { salvarDB(db); salvarRegistroSessoes(reg); }
      lista.sort((a, b) => (b.esteAparelho - a.esteAparelho) ||
        String(b.ultimoAcesso).localeCompare(String(a.ultimoAcesso)));
      return json(res, 200, { sessoes: lista });
    }
    if (rota === "/painel/api/sessoes/encerrar" && req.method === "POST") {
      const b = await lerJSON(req);
      const reg = lerRegistroSessoes();
      const alvo = Object.entries(reg.sessoes).find(([, r]) => r.id === String(b.id || ""));
      if (!alvo) return json(res, 404, { erro: "Este aparelho não está mais conectado. Atualize a lista." });
      const propria = alvo[0] === hashDaSessao(req);
      apagarSessao(alvo[0]);
      logPainel(propria ? "Sessão encerrada neste aparelho (saiu do painel)."
        : "Sessão de outro aparelho encerrada pelo painel (" +
          (alvo[1].aparelho || "aparelho") + ").");
      if (propria)
        res.setHeader("Set-Cookie", "painel_sessao=; HttpOnly; Path=/painel; Max-Age=0");
      return json(res, 200, { ok: true, propria,
        mensagem: propria ? "Você saiu do painel neste aparelho."
          : "Aparelho desconectado. Ele vai precisar entrar de novo com a senha." });
    }
    if (rota === "/painel/api/avisos" && req.method === "GET")
      return json(res, 200, resumoAvisos());
    if (rota === "/painel/api/avisos/visto" && req.method === "POST") {
      const site = lerSiteDB();
      const marca = lerAvisos();
      const maior = lista => (Array.isArray(lista) ? lista : [])
        .reduce((m, x) => Math.max(m, Number(x && x.quando) || 0), 0);
      marca.pedidosVistosAte = Math.max(marca.pedidosVistosAte, maior(site.pedidos));
      marca.recadosVistosAte = Math.max(marca.recadosVistosAte, maior(site.recados));
      salvarAvisos(marca);
      return json(res, 200, Object.assign({ ok: true }, resumoAvisos()));
    }
    if (rota === "/painel/api/chaves" && req.method === "GET") {
      const dados = lerApiPainel();
      return json(res, 200, { chaves: dados.chaves.map(c => ({
        id: c.id, nome: c.nome, prefixo: c.prefixo, criadaEm: c.criadaEm,
        ultimoUso: c.ultimoUso || null, revogadaEm: c.revogadaEm || null })) });
    }
    if (rota === "/painel/api/chaves" && req.method === "POST") {
      const b = await lerJSON(req);
      const nome = textoLimpo(b.nome, 60) || "Chave do painel";
      const dados = lerApiPainel();
      if (dados.chaves.filter(c => !c.revogadaEm).length >= 10)
        return json(res, 400, { erro: "Você já tem 10 chaves ativas. Revogue uma que não usa antes de gerar outra." });
      const chave = "ro2015_" + crypto.randomBytes(24).toString("hex");
      const registro = { id: novoId(), nome, hash: hashToken(chave),
        prefixo: chave.slice(0, 13) + "…", criadaEm: new Date().toISOString(),
        ultimoUso: null, revogadaEm: null };
      dados.chaves.unshift(registro);
      salvarApiPainel(dados);
      logPainel("Chave do painel \"" + nome + "\" gerada.");
      return json(res, 201, { ok: true, chave,
        registro: { id: registro.id, nome, prefixo: registro.prefixo,
          criadaEm: registro.criadaEm },
        mensagem: "Copie a chave agora: ela só aparece esta vez. No painel fica guardado só o código dela embaralhado." });
    }
    if (rota === "/painel/api/chaves/revogar" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerApiPainel();
      const alvo = dados.chaves.find(c => c.id === String(b.id || ""));
      if (!alvo) return json(res, 404, { erro: "Chave não encontrada. Atualize a lista." });
      if (!alvo.revogadaEm) {
        alvo.revogadaEm = new Date().toISOString();
        salvarApiPainel(dados);
        logPainel("Chave do painel \"" + alvo.nome + "\" revogada.");
      }
      return json(res, 200, { ok: true,
        mensagem: "Chave \"" + alvo.nome + "\" revogada. Quem usava ela não entra mais." });
    }
    if (rota === "/painel/api/webhooks" && req.method === "GET") {
      const dados = lerApiPainel();
      return json(res, 200, { webhooks: dados.webhooks, eventos: EVENTOS_WEBHOOK });
    }
    if (rota === "/painel/api/webhooks" && req.method === "POST") {
      const b = await lerJSON(req);
      const evento = String(b.evento || "");
      if (!EVENTOS_WEBHOOK.includes(evento))
        return json(res, 400, { erro: "Escolha o aviso: música tocou, pedido novo ou recado novo." });
      const url = urlPublicaSegura(textoLimpo(b.url, 500));
      if (!url)
        return json(res, 400, { erro: "Endereço inválido. Cole um endereço público começando com https:// (endereço interno ou do próprio computador não é aceito, por segurança)." });
      const dados = lerApiPainel();
      if (dados.webhooks.length >= 10)
        return json(res, 400, { erro: "Você já tem 10 avisos automáticos. Apague um que não usa antes de criar outro." });
      if (dados.webhooks.some(w => w.evento === evento && w.url === url.toString()))
        return json(res, 409, { erro: "Este endereço já recebe este aviso." });
      const hook = { id: novoId(), evento, url: url.toString(),
        criadoEm: new Date().toISOString(), ultimoEnvio: null };
      dados.webhooks.unshift(hook);
      salvarApiPainel(dados);
      vigiaWebhooks.pronto = false;
      logPainel("Aviso automático (webhook) criado para " + evento + ".");
      return json(res, 201, { ok: true, webhook: hook,
        mensagem: "Aviso salvo. Use o botão Testar para conferir se o endereço recebe." });
    }
    if (rota === "/painel/api/webhooks/apagar" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerApiPainel();
      const antes = dados.webhooks.length;
      dados.webhooks = dados.webhooks.filter(w => w.id !== String(b.id || ""));
      if (dados.webhooks.length === antes)
        return json(res, 404, { erro: "Aviso não encontrado. Atualize a lista." });
      salvarApiPainel(dados);
      return json(res, 200, { ok: true, mensagem: "Aviso automático apagado." });
    }
    if (rota === "/painel/api/webhooks/testar" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerApiPainel();
      const hook = dados.webhooks.find(w => w.id === String(b.id || ""));
      if (!hook) return json(res, 404, { erro: "Aviso não encontrado. Atualize a lista." });
      const resultado = await enviarWebhook(hook, "teste",
        { mensagem: "Teste do painel RO2015: se você recebeu, o aviso está funcionando." });
      hook.ultimoEnvio = { quando: new Date().toISOString(), ok: resultado.ok,
        status: resultado.status, texto: resultado.texto };
      salvarApiPainel(dados);
      return json(res, 200, { ok: resultado.ok, status: resultado.status,
        mensagem: resultado.ok
          ? "Teste entregue! " + resultado.texto
          : "O teste não foi entregue. " + resultado.texto });
    }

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

    /* ===== Playlists: criar, editar tudo, músicas, excluir, duplicar =====
       O Alex edita tudo pelo painel, igual ao de referência: nome,
       descrição, tipo, ordem, peso, vinheta, frequência, opções,
       agendamento e as músicas. Salvar preserva campos que a tela não
       mostra (busca a playlist e devolve como está, mudando só o editado). */
    /* Na API do servidor o tipo avançado se chama "custom" (a tela
       antiga mandava "advanced" e o servidor recusava). */
    const TIPOS_PLAYLIST = ["default", "once_per_x_songs", "once_per_x_minutes", "once_per_hour", "custom"];
    const ORDENS_PLAYLIST = ["shuffle", "random", "sequential"];
    function validarPlaylist(b, parcial) {
      const corpo = {};
      if (!parcial || b.nome !== undefined) {
        corpo.name = textoLimpo(b.nome, 120);
        if (!corpo.name) return { erro: "Dê um nome para a playlist." };
      }
      if (b.descricao !== undefined) corpo.description = textoLimpo(b.descricao, 500);
      if (b.tipo !== undefined) {
        const tipo = b.tipo === "advanced" ? "custom" : b.tipo;
        if (!TIPOS_PLAYLIST.includes(tipo)) return { erro: "Escolha um tipo de playlist válido." };
        corpo.type = tipo;
      }
      if (b.ordem !== undefined) {
        if (!ORDENS_PLAYLIST.includes(b.ordem)) return { erro: "Escolha a ordem das músicas (aleatória ou sequencial)." };
        corpo.order = b.ordem;
      }
      const numero = (v, min, max, rotulo) => {
        const n = Number(v);
        if (!Number.isInteger(n) || n < min || n > max)
          return { erro: rotulo + " precisa ser um número de " + min + " a " + max + "." };
        return { valor: n };
      };
      if (b.peso !== undefined) { const r = numero(b.peso, 1, 25, "O peso"); if (r.erro) return r; corpo.weight = r.valor; }
      if (b.prioridade !== undefined) { const r = numero(b.prioridade, 1, 25, "A prioridade"); if (r.erro) return r; corpo.priority = r.valor; }
      if (b.aCadaMusicas !== undefined) { const r = numero(b.aCadaMusicas, 1, 10000, "A cada quantas músicas"); if (r.erro) return r; corpo.play_per_songs = r.valor; }
      if (b.aCadaMinutos !== undefined) { const r = numero(b.aCadaMinutos, 1, 1440, "A cada quantos minutos"); if (r.erro) return r; corpo.play_per_minutes = r.valor; }
      if (b.minutoDaHora !== undefined) { const r = numero(b.minutoDaHora, 0, 59, "O minuto da hora"); if (r.erro) return r; corpo.play_per_hour_minute = r.valor; }
      const chaves = { ligada: "is_enabled", vinheta: "is_jingle", evitarDuplicadas: "avoid_duplicates",
        aceitarPedidos: "include_in_requests", sobDemanda: "include_in_on_demand",
        automacao: "include_in_automation", preservarFila: "preserve_queue_on_restart" };
      for (const [daTela, daApi] of Object.entries(chaves))
        if (b[daTela] !== undefined) corpo[daApi] = b[daTela] === true;
      if (b.agendamento !== undefined) {
        if (!Array.isArray(b.agendamento)) return { erro: "O agendamento veio de um jeito errado." };
        const itens = [];
        for (const item of b.agendamento) {
          const horaOk = v => Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 2359 &&
            Number(v) % 100 <= 59;
          if (!horaOk(item.inicio) || !horaOk(item.fim))
            return { erro: "Confira os horários do agendamento (hora e minuto válidos)." };
          const dias = (Array.isArray(item.dias) ? item.dias : []).map(Number)
            .filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
          itens.push({ start_time: Number(item.inicio), end_time: Number(item.fim),
            start_date: item.dataInicio || null, end_date: item.dataFim || null,
            days: [...new Set(dias)], loop_once: item.umaVez === true });
        }
        corpo.schedule_items = itens;
      }
      return { corpo };
    }
    function playlistEspecial(nome) {
      const n = String(nome || "").trim();
      if (RE_HORA_CERTA.test(n) || RE_HORA_MINUTOS.test(n)) return "hora certa";
      if (RE_VINHETAS.test(n)) return "vinhetas";
      if (/^(sertanejos 2024-2025|musicas de pagode|dance|internacional)$/i.test(n)) return "grade";
      return null;
    }
    if (rota === "/painel/api/playlists" && req.method === "GET")
      return json(res, 200, await azura("GET", S + "/playlists"));
    if (rota === "/painel/api/playlists" && req.method === "POST") {
      const b = await lerJSON(req);
      const v = validarPlaylist(b, false);
      if (v.erro) return json(res, 400, { erro: v.erro });
      const criada = await azura("POST", S + "/playlists", v.corpo);
      logPainel("Playlist criada: \"" + v.corpo.name + "\".");
      return json(res, 201, { ok: true, playlist: criada,
        mensagem: "Tudo certo! Playlist \"" + v.corpo.name + "\" criada." });
    }
    if (rota === "/painel/api/playlists/embaralhar" && req.method === "POST") {
      const r = await embaralharPlaylistsMusica("botao do painel");
      if (!r) return json(res, 409, { erro: "Já estou embaralhando agora. Espera um instante e aperta de novo." });
      if (!r.embaralhadas.length)
        return json(res, 502, { erro: "Não consegui embaralhar agora" +
          (r.falhas.length ? ": " + r.falhas[0] : ".") });
      return json(res, 200, { ok: true, embaralhadas: r.embaralhadas,
        ajustadas: r.ajustadas, falhas: r.falhas,
        mensagem: "Tudo certo! Músicas embaralhadas: " + r.embaralhadas.join(", ") +
          ". Todo dia às 04:30 embaralho de novo sozinho, pra não repetir a mesma ordem." +
          (r.falhas.length ? " Falhou em: " + r.falhas.join("; ") : "") });
    }
    if (rota === "/painel/api/transicao/sem-montar" && req.method === "POST") {
      const t = await garantirTransicaoSemMontar("botao do painel");
      if (!t) return json(res, 409, { erro: "Já estou ajustando a transição agora. Espera um instante e aperta de novo." });
      if (!t.aplicado) return json(res, 502, { erro: "Não consegui desligar a mistura das músicas agora: " + (t.erro || "tente de novo.") });
      return json(res, 200, { ok: true, transicao: t,
        mensagem: "Tudo certo! Uma música não monta mais em cima da outra: cada uma toca até o fim, com a pausinha natural, e só então entra a próxima." +
          (t.reiniciado ? " Reiniciei o AutoDJ uma vez pra valer na hora." : "") });
    }
    const mPlaylist = rota.match(/^\/painel\/api\/playlists\/(\d+)\/(toggle|reshuffle)$/);
    if (mPlaylist && req.method === "POST") {
      /* Este servidor recusa POST aqui ("Method not allowed. Must be
         OPTIONS, PUT" ao desligar duplicata em 30/12/2026): usa PUT,
         e no toggle cai para atualizar is_enabled se precisar. */
      try {
        return json(res, 200, await azura("PUT", S + "/playlist/" + mPlaylist[1] + "/" + mPlaylist[2]));
      } catch (e) {
        if (mPlaylist[2] !== "toggle") throw e;
        const atual = await azura("GET", S + "/playlist/" + mPlaylist[1]);
        const salva = await atualizarPlaylist(mPlaylist[1], { is_enabled: !atual.is_enabled });
        return json(res, 200, { ok: true, playlist: salva, ligada: !!salva.is_enabled });
      }
    }
    const mPlId = rota.match(/^\/painel\/api\/playlists\/(\d+)$/);
    if (mPlId && req.method === "GET")
      return json(res, 200, await azura("GET", S + "/playlist/" + mPlId[1]));
    if (mPlId && req.method === "POST") {
      const b = await lerJSON(req);
      const v = validarPlaylist(b, true);
      if (v.erro) return json(res, 400, { erro: v.erro });
      const salva = await atualizarPlaylist(mPlId[1], v.corpo);
      logPainel("Playlist editada: \"" + (salva.name || v.corpo.name || mPlId[1]) + "\".");
      return json(res, 200, { ok: true, playlist: salva,
        mensagem: "Tudo certo! Playlist \"" + (salva.name || "") + "\" salva." });
    }
    const mPlApagar = rota.match(/^\/painel\/api\/playlists\/(\d+)\/apagar$/);
    if (mPlApagar && req.method === "POST") {
      const b = await lerJSON(req);
      if (b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para excluir a playlist. As músicas continuam na biblioteca." });
      const atual = await azura("GET", S + "/playlist/" + mPlApagar[1]);
      await azura("DELETE", S + "/playlist/" + mPlApagar[1]);
      logPainel("Playlist excluída: \"" + (atual.name || mPlApagar[1]) + "\".");
      return json(res, 200, { ok: true,
        mensagem: "Playlist \"" + (atual.name || "") + "\" excluída. As músicas continuam na biblioteca." });
    }
    const mPlDuplicar = rota.match(/^\/painel\/api\/playlists\/(\d+)\/duplicar$/);
    if (mPlDuplicar && req.method === "POST") {
      const atual = await azura("GET", S + "/playlist/" + mPlDuplicar[1]);
      const corpo = {};
      for (const campo of CAMPOS_PLAYLIST)
        if (atual && atual[campo] !== undefined && campo !== "name") corpo[campo] = atual[campo];
      corpo.name = textoLimpo((atual.name || "Playlist") + " (cópia)", 120);
      const copia = await azura("POST", S + "/playlists", corpo);
      /* Copia as músicas: lê os arquivos da original e atribui à cópia,
         preservando as outras playlists de cada arquivo. */
      let copiadas = 0, falhas = 0;
      try {
        const d = await azura("GET", S + "/files/list");
        const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
        for (const i of itens) {
          const m = i.media || i;
          const pls = (m.playlists || []).map(x => typeof x === "object" ? x.id : x);
          if (!m.id || !pls.includes(Number(mPlDuplicar[1]))) continue;
          try {
            await azura("PUT", S + "/file/" + m.id, { playlists: [...new Set([...pls, copia.id])] });
            copiadas++;
          } catch { falhas++; }
        }
      } catch { falhas++; }
      logPainel("Playlist duplicada: \"" + corpo.name + "\" (" + copiadas + " músicas).");
      return json(res, 201, { ok: true, playlist: copia, copiadas,
        mensagem: "Tudo certo! Cópia \"" + corpo.name + "\" criada com " + copiadas + " música(s)." +
          (falhas ? " Algumas músicas não copiaram; confira na lista." : "") });
    }
    /* Músicas de uma playlist: lista paginada/buscável, adicionar da
       biblioteca e remover só da playlist (arquivo continua). */
    const mPlMusicas = rota.match(/^\/painel\/api\/playlists\/(\d+)\/musicas$/);
    if (mPlMusicas && req.method === "GET") {
      const id = Number(mPlMusicas[1]);
      const busca = (url.searchParams.get("busca") || "").toLowerCase();
      const pagina = Math.max(1, Number(url.searchParams.get("pagina")) || 1);
      const porPagina = Math.min(100, Math.max(10, Number(url.searchParams.get("porPagina")) || 50));
      const d = await azura("GET", S + "/files/list");
      const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
      const todas = itens.map(i => {
        const m = i.media || i;
        return { id: m.id || i.id || null,
          titulo: m.title || String(i.name || m.path || "").split("/").pop().replace(/\.[a-z0-9]+$/i, ""),
          artista: m.artist || "", album: m.album || "", genero: m.genre || "",
          isrc: m.isrc || "", capa: m.art || null, caminho: i.path || m.path || "",
          playlists: (m.playlists || []).map(x => typeof x === "object" ? x.id : x) };
      }).filter(i => i.id && i.playlists.includes(id));
      const filtradas = busca
        ? todas.filter(i => (i.titulo + " " + i.artista + " " + i.caminho).toLowerCase().includes(busca))
        : todas;
      return json(res, 200, { total: todas.length, encontradas: filtradas.length,
        pagina, porPagina, paginas: Math.max(1, Math.ceil(filtradas.length / porPagina)),
        musicas: filtradas.slice((pagina - 1) * porPagina, pagina * porPagina) });
    }
    const mPlMusicaAcao = rota.match(/^\/painel\/api\/playlists\/(\d+)\/musicas\/(adicionar|remover)$/);
    if (mPlMusicaAcao && req.method === "POST") {
      const b = await lerJSON(req);
      const playlistId = Number(mPlMusicaAcao[1]);
      const ids = (Array.isArray(b.arquivoIds) ? b.arquivoIds : [b.arquivoId])
        .map(Number).filter(n => n > 0).slice(0, 200);
      if (!ids.length) return json(res, 400, { erro: "Escolha pelo menos uma música." });
      let feitas = 0; const falhas = [];
      for (const mediaId of ids) {
        try {
          const atual = await azura("GET", S + "/file/" + mediaId);
          const atuais = (atual.playlists || []).map(x => typeof x === "object" ? x.id : x);
          const novas = mPlMusicaAcao[2] === "adicionar"
            ? [...new Set([...atuais, playlistId])]
            : atuais.filter(x => x !== playlistId);
          await azura("PUT", S + "/file/" + mediaId, { playlists: novas });
          feitas++;
        } catch (e) { falhas.push(e.message); }
      }
      if (!feitas)
        return json(res, 502, { erro: "Não consegui " +
          (mPlMusicaAcao[2] === "adicionar" ? "adicionar" : "remover") + " as músicas: " + falhas.join(" · ") });
      logPainel("Playlist " + playlistId + ": " + feitas + " música(s) " +
        (mPlMusicaAcao[2] === "adicionar" ? "adicionada(s)" : "removida(s)") + ".");
      return json(res, 200, { ok: true, feitas,
        mensagem: "Tudo certo! " + feitas + " música(s) " +
          (mPlMusicaAcao[2] === "adicionar" ? "entraram na playlist." : "saíram da playlist. Os arquivos continuam na biblioteca.") +
          (falhas.length ? " " + falhas.length + " não deu(ram) certo." : "") });
    }

    /* Hora certa e vinhetas: leitura da frequência atual */
    if (rota === "/painel/api/hora-certa-vinhetas" && req.method === "GET") {
      /* Sem chave/servidor fora, a escolha de voz continua acessível. */
      let lista = [], erroServidor = null;
      try { lista = await listarPlaylists(); }
      catch (e) { erroServidor = e.message; }
      const { novas, antigas, vinhetas } = classificarPlaylists(lista);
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
        } : { encontrada: false, frequencia: null, ligada: false },
        voz: resumoVozHoraCerta(),
        minutos: Object.assign({}, lerStreaming().horaMinutos, (() => {
          const pl = lista.find(p => RE_HORA_MINUTOS.test(String(p.name || "").trim()));
          return { playlistExiste: !!pl,
            playlistArquivos: pl ? (Number(pl.num_songs) || 0) : 0,
            /* diagnóstico do vigia (contadas/desdeVinheta/ultimoErro já
               vem em horaMinutos): conferir sem abrir o servidor */
            contadas: vigia.contadas, desdeVinheta: vigia.desdeVinheta,
            vigia: { contadas: vigia.contadas, desdeVinheta: vigia.desdeVinheta,
              ultimoDisparo: vigia.ultimoDisparo,
              ultimoErro: lerStreaming().horaMinutos.ultimoErro || null } };
        })()),
        erroServidor
      });
    }

    /* Escolher a voz (mulher/homem) da hora certa e das vinhetas.
       Salva a escolha; a troca no ar só acontece quando os arquivos da
       voz escolhida forem gerados e subidos no servidor (hora com
       minutos + vinhetas + vigia). Até lá, pendente = true. */
    if (rota === "/painel/api/hora-certa/voz" && req.method === "POST") {
      const b = await lerJSON(req);
      const voz = VOZES_HORA_CERTA.find(x => x.id === String(b.voz || ""));
      if (!voz) return json(res, 400, { erro: "Escolha uma voz da lista." });
      const dados = lerStreaming();
      dados.horaCertaVoz = Object.assign({}, dados.horaCertaVoz,
        { escolhida: voz.id, atualizadoEm: new Date().toISOString() });
      salvarStreaming(dados);
      logPainel("Voz da hora certa escolhida: " + voz.nome);
      const resumo = resumoVozHoraCerta(dados);
      return json(res, 200, { ok: true, voz: resumo,
        mensagem: resumo.pendente
          ? "Voz " + voz.nome + " salva. No ar ainda está a voz anterior: a troca vale depois de gerar e subir os arquivos dessa voz no servidor."
          : "Voz " + voz.nome + " salva — é a que já está no ar." });
    }

    /* Vigia da hora com minutos: ligar/desligar + frequência.
       Só liga de verdade se a playlist "Hora Certa Minutos" existir no
       servidor; senão avisa o passo que falta, sem fingir. */
    if (rota === "/painel/api/hora-certa/minutos" && req.method === "POST") {
      const b = await lerJSON(req);
      const frequencia = lerFrequencia(b);
      if (frequencia === null)
        return json(res, 400, { erro: "Escolha a cada quantas músicas a hora certa fala (de 1 a 100)." });
      const ligado = b.ligado === true;
      let playlist = null;
      try { playlist = await playlistHoraMinutos(); } catch (e) {
        return json(res, 502, { erro: "Não consegui ler as playlists do servidor agora: " + e.message });
      }
      if (ligado && !playlist)
        return json(res, 409, { erro: "Ainda falta um passo no servidor: subir a pasta hora-certa-minutos e criar a playlist \"Hora Certa Minutos\" com esses arquivos. Sem ela, o vigia não tem o que falar — por isso não liguei." });
      let antigasDesligadas = 0;
      if (ligado) {
        /* Ligou a nova (hora e minutos): desliga as 24 antigas da voz de
           mulher, senão fala duas vezes. Elas ficam guardadas, só desligadas. */
        try {
          const { hora } = classificarPlaylists(await listarPlaylists());
          for (const pl of hora) {
            if (pl.is_enabled) { await atualizarPlaylist(pl.id, { is_enabled: false }); antigasDesligadas++; }
          }
        } catch (e) {
          return json(res, 502, { erro: "Não consegui desligar a hora certa antiga, então não liguei a nova para não falar duas vezes: " + e.message });
        }
      }
      const dados = lerStreaming();
      dados.horaMinutos = Object.assign({}, dados.horaMinutos,
        { ligado, frequencia, playlistPronta: !!playlist, atualizadoEm: new Date().toISOString() });
      salvarStreaming(dados);
      vigia.contadas = 0; /* zerou porque o Alex mexeu na tela: guarda o zero também */
      salvarVigiaHora();
      logPainel("Vigia da hora com minutos " + (ligado ? "ligado (a cada " + frequencia + " músicas)" : "desligado") + ".");
      return json(res, 200, { ok: true, minutos: dados.horaMinutos,
        mensagem: ligado
          ? "Tudo certo! Hora certa com minutos ligada: fala a cada " + frequencia + " músicas, com hora e minutos." +
            (antigasDesligadas ? " A antiga, da voz de mulher, foi desligada (" + antigasDesligadas + " playlists guardadas)." : "")
          : "Vigia da hora com minutos desligado. As playlists antigas continuam como estão." });
    }
    /* Testar agora: coloca na fila o arquivo do minuto em que vai tocar */
    if (rota === "/painel/api/hora-certa/minutos/testar" && req.method === "POST") {
      const playlist = await playlistHoraMinutos().catch(() => null);
      if (!playlist)
        return json(res, 409, { erro: "Ainda falta subir a pasta hora-certa-minutos e criar a playlist \"Hora Certa Minutos\" no servidor. Sem ela não tem o que testar." });
      let np = {}, dadosNP = null;
      try {
        const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
          { signal: AbortSignal.timeout(15000) });
        if (r.ok) { dadosNP = await r.json(); np = dadosNP.now_playing || {}; }
      } catch {}
      let alvo;
      try { alvo = await dispararHoraMinutos(np, dadosNP); }
      catch (e) { return json(res, 502, { erro: "Não consegui colocar a hora certa na fila: " + e.message }); }
      logPainel("Teste da hora com minutos: " + alvo.hora + ":" + alvo.minuto + ".");
      return json(res, 200, { ok: true, horaFalada: alvo.hora + ":" + alvo.minuto,
        mensagem: "Tudo certo! Coloquei na fila: depois das músicas já enfileiradas, ela fala " +
          alvo.hora + "h" + alvo.minuto + "." });
    }

    /* Instalar os áudios da voz Homem 1: cria/garante a playlist
       "Hora Certa Minutos" e coloca nela todos os arquivos da pasta
       hora-certa-minutos que o Alex subiu pelo WinSCP — sem ele
       adicionar 1.440 arquivos um a um nem usar outro painel.
       Idempotente e honesto: pasta ausente/vazia = erro dizendo o
       passo que falta, sem criar playlist vazia nem fingir sucesso.
       Não mexe na hora certa antiga, nas vinhetas nem na grade. */
    if (rota === "/painel/api/hora-certa/instalar-homem1" && req.method === "POST") {
      const b = await lerJSON(req);
      if (b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para instalar os áudios da voz Homem 1." });
      if (instalandoHomem1)
        return json(res, 409, { erro: "A instalação já está andando. Aguarde ela terminar para apertar de novo." });
      instalandoHomem1 = true;
      try {
        let arquivos;
        try { arquivos = await listarArquivosPasta(PASTA_HORA_MINUTOS); }
        catch (e) {
          if (e.status === 503) throw e; /* sem chave: mensagem já diz o passo */
          return json(res, 409, { erro: "Não achei a pasta hora-certa-minutos no servidor (" +
            e.message + "). Suba a pasta hora-certa-minutos pelo WinSCP primeiro e aperte o botão de novo." });
        }
        if (!arquivos.length)
          return json(res, 409, { erro: "A pasta hora-certa-minutos está vazia (ou não existe) no servidor. Suba os 1.440 áudios dela pelo WinSCP primeiro e aperte o botão de novo — não criei playlist vazia." });
        /* Vinhetas novas: só contar. Entrar na playlist "Vinhetas" é
           passo separado, para não misturar a voz antiga com a nova. */
        const vinhetasNovas = await listarArquivosPasta(PASTA_VINHETAS_HOMEM1)
          .then(l => l.length).catch(() => 0);

        let playlist = await playlistHoraMinutos();
        let playlistCriada = false;
        if (!playlist) {
          playlist = await azura("POST", S + "/playlists", Object.assign(
            { description: "Hora certa com minutos (voz Homem 1). Quem dispara é o painel, a cada X músicas." },
            CAMPOS_HORA_MINUTOS));
          playlistCriada = true;
        } else {
          const divergente = playlistDiverge(playlist, CAMPOS_HORA_MINUTOS);
          /* atualizarPlaylist preserva agendamento e campos que a tela
             não mostra; só garantimos os campos do vigia. */
          if (divergente) playlist = await atualizarPlaylist(playlist.id, CAMPOS_HORA_MINUTOS);
        }
        const playlistId = Number(playlist && playlist.id);
        if (!playlistId)
          return json(res, 502, { erro: "O servidor não devolveu a playlist \"Hora Certa Minutos\". Tente de novo em instantes." });

        const r = await atribuirArquivosPlaylist(arquivos, playlistId);
        vigia.idsHora = null; vigia.idsQuando = 0; /* testar já usa os ids novos */
        const dados = lerStreaming();
        dados.horaMinutos = Object.assign({}, dados.horaMinutos, { playlistPronta: true });
        salvarStreaming(dados);
        logPainel("Voz Homem 1 instalada: playlist \"Hora Certa Minutos\" " +
          (playlistCriada ? "criada" : "já existia") + ", " + r.atribuidos +
          " arquivo(s) atribuído(s), " + r.jaEstavam + " já estava(m), " +
          r.falhas.length + " falha(s). Vinhetas novas encontradas: " + vinhetasNovas + ".");
        const resumo = {
          ok: r.falhas.length === 0,
          playlistCriada,
          playlistId,
          arquivosEncontrados: arquivos.length,
          atribuidos: r.atribuidos,
          jaEstavam: r.jaEstavam,
          falhas: r.falhas.length,
          falhasDetalhe: r.falhas.slice(0, 20),
          vinhetasNovasEncontradas: vinhetasNovas
        };
        if (!r.atribuidos && !r.jaEstavam)
          return json(res, 502, Object.assign(resumo, { erro:
            "Não consegui colocar nenhum dos " + arquivos.length +
            " áudios na playlist. Primeira falha: " +
            (r.falhas[0] ? r.falhas[0].arquivo + " — " + r.falhas[0].erro : "sem detalhe") +
            ". Confira o servidor e aperte o botão de novo." }));
        return json(res, 200, Object.assign(resumo, { mensagem:
          "Tudo certo! Voz Homem 1 instalada: " + arquivos.length +
          " áudio(s) na pasta, " + r.atribuidos + " colocado(s) agora na playlist \"Hora Certa Minutos\"" +
          (r.jaEstavam ? ", " + r.jaEstavam + " já estava(m) lá" : "") +
          (playlistCriada ? " (playlist criada agora)" : " (a playlist já existia, não dupliquei)") + "." +
          (r.falhas.length ? " ⚠️ " + r.falhas.length + " arquivo(s) falharam — aperte o botão de novo para tentar só os que faltam." : "") +
          (vinhetasNovas ? " Achei também " + vinhetasNovas + " vinheta(s) nova(s) na pasta vinhetas-homem1; elas ainda NÃO entraram no ar (troca é o próximo passo, para não misturar com a voz antiga)." : "") +
          " Agora aperte ▶ Testar agora e ouça a hora com minutos." }));
      } finally { instalandoHomem1 = false; }
    }


    /* Trocar as vinhetas para a voz Homem 1: coloca as 4 novas na
       playlist Vinhetas e tira as antigas dela (arquivos ficam guardados
       no servidor, só saem da playlist). */
    if (rota === "/painel/api/vinhetas/trocar-homem1" && req.method === "POST") {
      const b = await lerJSON(req);
      if (b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para trocar as vinhetas para a voz Homem 1." });
      const novas = await listarArquivosPasta(PASTA_VINHETAS_HOMEM1).catch(() => []);
      if (!novas.length)
        return json(res, 409, { erro: "Não achei as vinhetas novas na pasta vinhetas-homem1 do servidor. Suba a pasta pelo WinSCP primeiro." });
      const { vinhetas } = classificarPlaylists(await listarPlaylists());
      if (!vinhetas)
        return json(res, 409, { erro: "Não achei a playlist Vinhetas no servidor." });
      const vinId = Number(vinhetas.id);
      const r = await atribuirArquivosPlaylist(novas, vinId);
      if (r.falhas.length && !r.atribuidos && !r.jaEstavam)
        return json(res, 502, { erro: "Não consegui colocar as vinhetas novas na playlist: " + r.falhas[0].erro + ". As antigas continuam no ar." });
      let tiradas = 0; const falhasTirar = [];
      const antigas = await listarArquivosPasta("vinhetas").catch(() => []);
      for (const arq of antigas) {
        try {
          let atuais = arq.playlists;
          if (!Array.isArray(atuais)) {
            const atual = await azura("GET", S + "/file/" + arq.id);
            atuais = (atual.playlists || []).map(x => Number(typeof x === "object" ? x.id : x)).filter(Boolean);
          }
          if (!atuais.includes(vinId)) continue;
          await azura("PUT", S + "/file/" + arq.id,
            { playlists: atuais.filter(id => id !== vinId) });
          tiradas++;
        } catch (e) { falhasTirar.push(e.message); }
      }
      logPainel("Vinhetas trocadas para Homem 1: " + (r.atribuidos + r.jaEstavam) +
        " nova(s) na playlist, " + tiradas + " antiga(s) tirada(s) da playlist.");
      return json(res, 200, { ok: true, novas: r.atribuidos + r.jaEstavam, tiradas,
        mensagem: "Tudo certo! Vinhetas agora na voz Homem 1: " + (r.atribuidos + r.jaEstavam) +
          " nova(s) na playlist e " + tiradas + " antiga(s) fora dela (guardadas no servidor)." +
          (falhasTirar.length ? " ⚠️ " + falhasTirar.length + " antiga(s) não saíram — aperte o botão de novo." : "") });
    }

    /* Instalar as vinhetas longas profissionais (aprovadas pelo Alex em
       18/12/2026): os 6 MP3 moram no site (painel/vinhetas-longas/) e o
       painel sobe cada um para a pasta vinhetas-longas/ do servidor da
       rádio, coloca os 6 na playlist Vinhetas e tira dela as curtas
       vinheta-1..4 (a limpeza automática apaga esses arquivos do
       servidor). Idempotente:
       arquivo que já existe no servidor é localizado e reutilizado, e
       quem já está na playlist não duplica. Sem WinSCP. */
    if (rota === "/painel/api/vinhetas/instalar-longas" && req.method === "POST") {
      const b = await lerJSON(req);
      if (b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para instalar as vinhetas longas profissionais." });
      if (!AZURA_KEY)
        return json(res, 503, { erro: "O painel está sem a chave do servidor (AZURACAST_API_KEY). Sem ela não consigo subir as vinhetas." });
      const nomes = [1, 2, 3, 4, 5, 6].map(n => "vinheta-longa-nova-" + n + ".mp3");
      const locais = [];
      for (const nome of nomes) {
        try {
          const mp3 = fs.readFileSync(path.join(__dirname, "painel", "vinhetas-longas", nome));
          if (!mp3.length) throw new Error("arquivo vazio");
          locais.push({ nome, mp3 });
        } catch (e) {
          return json(res, 500, { erro: "Não achei " + nome + " no site (" + e.message + "). Nada foi alterado na rádio." });
        }
      }
      const { vinhetas } = classificarPlaylists(await listarPlaylists());
      if (!vinhetas)
        return json(res, 409, { erro: "Não achei a playlist Vinhetas no servidor. Nada foi alterado." });
      const vinId = Number(vinhetas.id);
      /* Sobe (ou reutiliza) cada vinheta longa e coloca na playlist */
      const { prontas, falhasSubir, subidas, reutilizadas, r } =
        await garantirVinhetasLongas(vinId);
      if (!prontas.length)
        return json(res, 502, { erro: "Não consegui subir nenhuma vinheta longa. Primeira falha: " +
          (falhasSubir[0] ? falhasSubir[0].arquivo + " — " + falhasSubir[0].erro : "sem detalhe") +
          ". As vinhetas atuais continuam no ar.", falhas: falhasSubir.length });
      if (r.falhas.length && !r.atribuidos && !r.jaEstavam)
        return json(res, 502, { erro: "Subi as vinhetas longas, mas não consegui colocar na playlist: " +
          r.falhas[0].erro + ". As atuais continuam no ar." });
      /* Tira da playlist TODAS as curtas vinheta-1..4, de qualquer
         pasta (a limpeza automática apaga os arquivos). Varre a biblioteca
         inteira — raiz e todas as pastas — porque cópia esquecida
         fora de vinhetas-homem1/ e vinhetas/ voltou ao ar com a voz
         antiga em 18/12/2026. Assim a playlist Vinhetas fica só com
         as 6 longas. Idempotente: clicar de novo não tira nada. */
      let tiradas = 0; const falhasTirar = [];
      const tiradasDetalhe = [];
      const candidatas = new Map();
      const { pastas, completa, erro: erroPastas } = await listarPastasBiblioteca();
      if (!completa)
        falhasTirar.push("não consegui listar todas as pastas (" + erroPastas +
          "); varri só as conhecidas e a raiz");
      let indicePasta = 0;
      async function varrerPasta() {
        while (indicePasta < pastas.length) {
          const pasta = pastas[indicePasta++];
          let itens;
          try { itens = await listarArquivosPasta(pasta); }
          catch (e) {
            falhasTirar.push("pasta " + (pasta || "(raiz)") + ": " + e.message);
            continue;
          }
          for (const i of itens)
            if (/^vinheta-[1-4]\.mp3$/i.test(i.nome) && !candidatas.has(i.id))
              candidatas.set(i.id, i);
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, pastas.length) }, varrerPasta));
      for (const arq of candidatas.values()) {
        try {
          let atuais = arq.playlists;
          if (!Array.isArray(atuais)) {
            const atual = await azura("GET", S + "/file/" + arq.id);
            atuais = (atual.playlists || []).map(x => Number(typeof x === "object" ? x.id : x)).filter(Boolean);
          }
          if (!atuais.includes(vinId)) continue;
          await azura("PUT", S + "/file/" + arq.id,
            { playlists: atuais.filter(id => id !== vinId) });
          tiradas++;
          const pastaArq = arq.caminho && arq.caminho.includes("/")
            ? arq.caminho.slice(0, arq.caminho.lastIndexOf("/"))
            : (arq.pasta || "");
          tiradasDetalhe.push({ arquivo: arq.nome, pasta: pastaArq || "(raiz)" });
        } catch (e) { falhasTirar.push(arq.nome + ": " + e.message); }
      }
      const pastasTiradas = [...new Set(tiradasDetalhe.map(t => t.pasta))];
      const naPlaylist = r.atribuidos + r.jaEstavam;
      const falhasTotal = falhasSubir.length + r.falhas.length + falhasTirar.length;
      logPainel("Vinhetas longas instaladas: " + subidas + " subida(s), " +
        reutilizadas + " já estava(m) no servidor, " + naPlaylist +
        " na playlist Vinhetas, " + tiradas + " curta(s) tirada(s) da playlist" +
        (pastasTiradas.length ? " (de: " + pastasTiradas.join(", ") + ")" : "") +
        ", " + pastas.length + " pasta(s) varrida(s), " +
        falhasTotal + " falha(s).");
      return json(res, 200, { ok: falhasTotal === 0, subidas, reutilizadas,
        naPlaylist, tiradas, tiradasDetalhe, pastasVarridas: pastas.length,
        varreduraCompleta: completa && !falhasTirar.length, falhas: falhasTotal,
        mensagem: "Tudo certo! Vinhetas longas profissionais no ar: " + naPlaylist +
          " na playlist (" + subidas + " subida(s) agora" +
          (reutilizadas ? ", " + reutilizadas + " já estava(m) no servidor" : "") +
          ") e " + tiradas + " curtinha(s) fora dela" +
          (pastasTiradas.length ? " (de: " + pastasTiradas.join(", ") + ")" : "") +
          " — varri " + pastas.length + " pasta(s)." +
          (falhasTotal ? " ⚠️ " + falhasTotal + " falha(s) — aperte o botão de novo para completar." : "") });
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
    /* Criar pasta nova na biblioteca (para o Alex adicionar as músicas
       que ele quer nela): cria de verdade no servidor, confere e
       devolve a pasta pronta para abrir e receber o envio. */
    if (rota === "/painel/api/pastas/criar" && req.method === "POST") {
      const b = await lerJSON(req);
      const pasta = await criarPastaBiblioteca(b.nome);
      invalidarCacheBiblioteca();
      logPainel(pasta.jaExistia
        ? "Pasta \"" + pasta.caminho + "\" já existia no servidor."
        : "Pasta criada no servidor: \"" + pasta.caminho + "\".");
      return json(res, pasta.jaExistia ? 200 : 201, {
        ok: true,
        pasta: { caminho: pasta.caminho, nome: pasta.nome, itens: 0 },
        jaExistia: pasta.jaExistia,
        mensagem: pasta.jaExistia
          ? "A pasta \"" + pasta.caminho + "\" já existia no servidor. Ela já está aberta para você adicionar as músicas."
          : "Pasta \"" + pasta.caminho + "\" criada no servidor! Ela já está aberta: é só enviar as músicas que você quer colocar nela."
      });
    }
    /* Apagar pasta vazia (ex.: a "Sertanejo batidao" zerada em
       22/12/2026): só apaga se estiver vazia de verdade no servidor,
       com confirmação — pasta com música dentro nunca é apagada aqui. */
    if (rota === "/painel/api/pastas/apagar" && req.method === "POST") {
      const b = await lerJSON(req);
      if (b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para apagar a pasta vazia do servidor." });
      const pasta = await apagarPastaVaziaBiblioteca(b.nome);
      invalidarCacheBiblioteca();
      logPainel("Pasta vazia apagada do servidor: \"" + pasta.caminho + "\".");
      return json(res, 200, {
        ok: true,
        pasta: { caminho: pasta.caminho, nome: pasta.nome },
        mensagem: "Pasta \"" + pasta.caminho + "\" apagada do servidor. Ela não aparece mais na lista de pastas."
      });
    }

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
      let limiteOuvintes = null;
      try {
        const perfil = await lerPerfilEstacao();
        const ml = Number(configFrontend(perfil.estacao).max_listeners);
        if (Number.isFinite(ml) && ml > 0) limiteOuvintes = ml;
      } catch {}
      return json(res, 200, {
        dias, conexoesHoje, picoHoje, tempoMedioSeg, grafico, limiteOuvintes,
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
      let anuncio = atual.anuncio, menus = atual.menus;
      if (b.anuncio !== undefined) {
        anuncio = normalizarAnuncioApp(b.anuncio);
        if (b.anuncio && textoLimpo(b.anuncio.link, 500) && !anuncio.link)
          return json(res, 400, { erro: "O link do anúncio precisa começar com https:// (ou ser uma página do próprio site, começando com /)." });
        if (anuncio.ligado && !anuncio.texto)
          return json(res, 400, { erro: "Escreva o texto do anúncio ou desligue o anúncio." });
      }
      if (b.menus !== undefined) {
        menus = normalizarMenusApp(b.menus);
        if (!menus) return json(res, 400, { erro: "Os menus do app vieram de um jeito errado." });
        const enviados = Array.isArray(b.menus) ? b.menus.filter(m => m && textoLimpo(m.nome, 40)) : [];
        if (enviados.length !== menus.length)
          return json(res, 400, { erro: "Confira os menus: cada item precisa de nome e de um link válido (https:// ou página do site começando com /)." });
      }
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
        anuncio, menus,
        pushCampanhas: atual.pushCampanhas || [],
        atualizadoEm: new Date().toISOString()
      };
      salvarApp(app);
      logPainel("App editado na Central de Apps (layout " + app.layout + ").");
      return json(res, 200, {
        ok: true, app,
        mensagem: "App salvo! A página de instalação já está com as suas mudanças."
      });
    }
    /* Notificacoes push: registra a campanha no historico. O envio de
       verdade precisa do app publicado com servico de push; a tela diz
       isso e aqui nada finge envio. */
    if (rota === "/painel/api/app/push" && req.method === "POST") {
      const b = await lerJSON(req);
      const app = lerApp();
      if (b.apagar) {
        app.pushCampanhas = (app.pushCampanhas || []).filter(c => c.id !== b.apagar);
        app.atualizadoEm = new Date().toISOString();
        salvarApp(app);
        return json(res, 200, { ok: true, app, mensagem: "Campanha de push apagada do histórico." });
      }
      const titulo = textoLimpo(b.titulo, 80), texto = textoLimpo(b.texto, 240);
      if (!titulo || !texto)
        return json(res, 400, { erro: "Escreva o título e o texto da notificação." });
      const campanha = { id: novoId(), titulo, texto,
        criadoEm: new Date().toISOString(), estado: "registrada" };
      app.pushCampanhas = [campanha, ...(app.pushCampanhas || [])].slice(0, 50);
      app.atualizadoEm = new Date().toISOString();
      salvarApp(app);
      logPainel("Campanha de push registrada: \"" + titulo + "\" (envio depende do app publicado com push).");
      return json(res, 201, { ok: true, app, campanha,
        mensagem: "Campanha registrada no histórico. O envio push de verdade só funciona com o app publicado e o serviço de push ligado — por enquanto nada foi enviado aos celulares." });
    }

    /* Site Home Page: ler e salvar/publicar */
    if (rota === "/painel/api/site-home" && req.method === "GET") {
      return json(res, 200, { home: lerSiteHome(),
        enderecoSite: "https://radiooliveira2015.com.br",
        enderecoPagina: origemDoPedido(req) + "/painel/home" });
    }
    if (rota === "/painel/api/site-home" && req.method === "POST") {
      const b = await lerJSON(req);
      const atual = lerSiteHome();
      const titulo = textoLimpo(b.titulo, 80);
      if (!titulo) return json(res, 400, { erro: "Dê um título para a página." });
      const logoUrl = textoLimpo(b.logoUrl, 500);
      if (logoUrl && !/^(https:\/\/|\/)/.test(logoUrl))
        return json(res, 400, { erro: "A logo precisa ser um endereço começando com https:// ou uma página do próprio site." });
      const redes = {};
      for (const k of ["instagram", "facebook", "youtube", "tiktok", "kwai", "whatsapp"]) {
        const v = textoLimpo(b.redes && b.redes[k], 500);
        if (v && !urlPublicaSegura(v))
          return json(res, 400, { erro: "Confira o link de " + k + ": precisa começar com https://" });
        redes[k] = v;
      }
      const home = {
        ativa: b.ativa !== false,
        titulo,
        slogan: textoLimpo(b.slogan, 160),
        aviso: textoLimpo(b.aviso, 200),
        descricao: textoLimpo(b.descricao, 500),
        cor: corValida(b.cor, atual.cor),
        cor2: corValida(b.cor2, atual.cor2),
        logoUrl, redes,
        blocos: {
          player: !(b.blocos && b.blocos.player === false),
          grade: !(b.blocos && b.blocos.grade === false),
          pedidos: !(b.blocos && b.blocos.pedidos === false),
          chat: !(b.blocos && b.blocos.chat === false)
        },
        publicadoEm: new Date().toISOString()
      };
      salvarSiteHome(home);
      logPainel("Site Home Page salva/publicada (página " + (home.ativa ? "ativa" : "em pausa") + ").");
      return json(res, 200, { ok: true, home,
        enderecoPagina: origemDoPedido(req) + "/painel/home",
        mensagem: home.ativa
          ? "Publicado! Slogan e aviso já valem também na homepage principal; cores, logo, redes e blocos valem na página /painel/home."
          : "Salvo com a página em pausa: /painel/home mostra o aviso de pausa. A homepage principal continua no ar, sem mudança." });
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


    /* Geo-Blocking: regra salva aqui + banned_countries real no servidor */
    if (rota === "/painel/api/geo-blocking" && req.method === "GET")
      return json(res, 200, await estadoGeo());
    if (rota === "/painel/api/geo-blocking" && req.method === "POST") {
      const b = await lerJSON(req);
      const geo = {
        ativo: !!b.ativo,
        modo: b.modo === "bloqueados" ? "bloqueados" : "permitidos",
        paises: paisesLimpos(b.paises),
        aplicado: false,
        precisaReiniciar: false,
        erroAplicacao: null,
        atualizadoEm: new Date().toISOString()
      };
      if (geo.ativo && geo.modo === "permitidos" && !geo.paises.length)
        return json(res, 400, { erro: "Escolha pelo menos um país permitido, senão ninguém consegue ouvir a rádio." });
      const bloqueados = paisesBloqueadosDaRegra(geo);
      try {
        const conferido = await atualizarPerfilEstacao(estacao => {
          estacao.frontend_config.banned_countries = bloqueados;
        });
        const noServidor = paisesLimpos(configFrontend(conferido.estacao).banned_countries);
        geo.aplicado = listasIguais(noServidor, bloqueados);
        geo.precisaReiniciar = !!conferido.estacao.needs_restart;
        if (!geo.aplicado) geo.erroAplicacao = "O servidor aceitou salvar, mas a lista conferida veio diferente. Confira e salve de novo.";
      } catch (e) {
        geo.erroAplicacao = e.message;
      }
      const dados = lerStreaming();
      dados.geo = geo;
      salvarStreaming(dados);
      logPainel("Geo-Blocking " + (geo.ativo ? "ligado" : "desligado") + " (" + geo.modo + ", " + geo.paises.length + " países marcados" + (geo.aplicado ? ", aplicado no servidor" : ", ainda não aplicado") + ").");
      return json(res, 200, {
        ok: true,
        geo,
        mensagem: geo.aplicado
          ? (geo.ativo ? "Regra salva e aplicada no servidor." : "Geo-Blocking desligado no servidor. Todos os países ouvem.")
          : "Regra salva no painel, mas ainda não aplicada no servidor: " + (geo.erroAplicacao || "tente de novo.")
      });
    }

    /* Proteção: locutores ao vivo, pedidos e bloqueios reais do servidor */
    if (rota === "/painel/api/protecao" && req.method === "GET")
      return json(res, 200, await estadoProtecao());
    if (rota === "/painel/api/protecao" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const atual = dados.protecao;
      const protecao = {
        locutoresAoVivo: b.locutoresAoVivo === undefined ? atual.locutoresAoVivo !== false : !!b.locutoresAoVivo,
        pedidosMusica: b.pedidosMusica === undefined ? !!atual.pedidosMusica : !!b.pedidosMusica,
        ipsBloqueados: b.ipsBloqueados === undefined ? (atual.ipsBloqueados || "") : linhasLimpas(b.ipsBloqueados, 100, 80),
        navegadoresBloqueados: b.navegadoresBloqueados === undefined ? (atual.navegadoresBloqueados || "") : linhasLimpas(b.navegadoresBloqueados, 50, 160),
        aplicado: false,
        precisaReiniciar: false,
        erroAplicacao: null,
        atualizadoEm: new Date().toISOString()
      };
      if (!ipsValidos(protecao.ipsBloqueados))
        return json(res, 400, { erro: "Confira os IPs bloqueados: um por linha, no formato 123.123.123.123 ou com /24 no fim." });
      try {
        const conferido = await atualizarPerfilEstacao(estacao => {
          estacao.enable_streamers = protecao.locutoresAoVivo;
          estacao.enable_requests = protecao.pedidosMusica;
          estacao.frontend_config.banned_ips = protecao.ipsBloqueados || null;
          estacao.frontend_config.banned_user_agents = comFlood(protecao.navegadoresBloqueados, dados.flood.ativo) || null;
        });
        const fc = configFrontend(conferido.estacao);
        protecao.aplicado =
          (conferido.estacao.enable_streamers !== false) === protecao.locutoresAoVivo &&
          !!conferido.estacao.enable_requests === protecao.pedidosMusica &&
          String(fc.banned_ips || "") === protecao.ipsBloqueados &&
          semFlood(fc.banned_user_agents || "") === protecao.navegadoresBloqueados;
        protecao.precisaReiniciar = !!conferido.estacao.needs_restart;
        if (!protecao.aplicado) protecao.erroAplicacao = "O servidor aceitou salvar, mas a conferência veio diferente. Confira e salve de novo.";
      } catch (e) {
        protecao.erroAplicacao = e.message;
      }
      dados.protecao = protecao;
      salvarStreaming(dados);
      logPainel("Proteção atualizada (locutores ao vivo " + (protecao.locutoresAoVivo ? "permitidos" : "bloqueados") + (protecao.aplicado ? ", aplicado no servidor" : ", ainda não aplicado") + ").");
      return json(res, 200, {
        ok: true,
        protecao,
        mensagem: protecao.aplicado
          ? "Proteção salva e aplicada no servidor."
          : "Proteção salva no painel, mas ainda não aplicada no servidor: " + (protecao.erroAplicacao || "tente de novo.")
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
      let aoVivo = null;
      try {
        const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
          { signal: AbortSignal.timeout(10000) });
        if (r.ok) { const d = await r.json();
          if (d.live && d.live.is_live) aoVivo = d.live.streamer_name || "locutor"; }
      } catch {}
      const locutores = (Array.isArray(lista) ? lista : []).map(l => ({
        id: l.id, usuario: l.username, nome: l.display_name, ativo: !!l.is_active,
        horarios: Array.isArray(l.schedule_items) ? l.schedule_items : [],
        aoVivo: !!(aoVivo && (aoVivo === l.display_name || aoVivo === l.username))
      }));
      return json(res, 200, { locutores, porta: 8005, aoVivo,
        servidor: AZURA_URL.replace(/^https?:\/\//, "") });
    }
    /* Editar locutor: nome, permissão de entrar (ativo), senha nova e
       horário. Horário só é dado como aplicado se voltar confirmado na
       leitura do servidor; senão a tela avisa a limitação. */
    if (rota === "/painel/api/locutores/editar" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id);
      if (!id) return json(res, 400, { erro: "Escolha o locutor." });
      let atual;
      try { atual = await azura("GET", S + "/streamer/" + id); }
      catch {
        const lista = await azura("GET", S + "/streamers");
        atual = (Array.isArray(lista) ? lista : []).find(l => Number(l.id) === id);
        if (!atual) return json(res, 404, { erro: "Locutor não encontrado no servidor." });
      }
      const corpo = Object.assign({}, atual);
      delete corpo.links; delete corpo.id;
      if (b.nome !== undefined) {
        corpo.display_name = textoLimpo(b.nome, 60);
        if (!corpo.display_name) return json(res, 400, { erro: "O nome do locutor não pode ficar vazio." });
      }
      if (b.ativo !== undefined) corpo.is_active = b.ativo === true;
      if (b.senhaNova) {
        if (String(b.senhaNova).length < 6)
          return json(res, 400, { erro: "A senha nova do locutor precisa de pelo menos 6 caracteres." });
        corpo.password = String(b.senhaNova);
      }
      let horarioPedido = null;
      if (b.horario !== undefined) {
        if (b.horario === null) { corpo.schedule_items = []; horarioPedido = []; }
        else {
          const dias = (Array.isArray(b.horario.dias) ? b.horario.dias : [])
            .map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
          const hhmm = t => { const m = String(t || "").match(/^(\d{2}):(\d{2})$/);
            return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? Number(m[1]) * 100 + Number(m[2]) : null; };
          const ini = hhmm(b.horario.inicio), fim = hhmm(b.horario.fim);
          if (!dias.length || ini === null || fim === null)
            return json(res, 400, { erro: "Para o horário, escolha os dias e os horários de início e fim." });
          horarioPedido = [{ start_time: ini, end_time: fim, days: [...new Set(dias)], loop_once: false }];
          corpo.schedule_items = horarioPedido;
        }
      }
      await azura("PUT", S + "/streamer/" + id, corpo);
      let conferido = null;
      try { conferido = await azura("GET", S + "/streamer/" + id); } catch {}
      const horarioAplicado = horarioPedido === null ? null
        : !!(conferido && JSON.stringify(conferido.schedule_items || []) ===
            JSON.stringify(horarioPedido));
      logPainel("Locutor editado (id " + id + ").");
      return json(res, 200, { ok: true, horarioAplicado,
        mensagem: "Locutor salvo no servidor." +
          (horarioPedido === null ? "" : horarioAplicado
            ? " Horário confirmado no servidor."
            : " Sendo honesto: o servidor não confirmou o horário, então ele pode não barrar entrada fora dele. Guarde o combinado na restrição da tela de Locutores.") });
    }
    if (rota === "/painel/api/locutores/apagar" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id);
      if (!id || b.confirmar !== true) return json(res, 400, { erro: "Confirme para apagar o locutor." });
      await azura("DELETE", S + "/streamer/" + id);
      logPainel("Locutor apagado (id " + id + ").");
      return json(res, 200, { ok: true, mensagem: "Locutor apagado. Ele não entra mais ao vivo." });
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
       o servidor espera em POST /station/{id}/files {path, file(base64)} */
    if (rota === "/painel/api/enviar-musica" && req.method === "POST") {
      const nome = path.basename(String(url.searchParams.get("nome") || "musica.mp3"));
      const pasta = String(url.searchParams.get("pasta") || "").replace(/\.\./g, "").replace(/^\/+|\/+$/g, "");
      if (!/\.(mp3|m4a|aac|ogg|flac|wav)$/i.test(nome))
        return json(res, 400, { erro: "Envie um arquivo de música (MP3, M4A, AAC, OGG, FLAC ou WAV)." });
      const buf = await lerCorpo(req, MAX_UPLOAD);
      if (!buf.length) return json(res, 400, { erro: "O arquivo chegou vazio." });
      const destino = pasta ? pasta + "/" + nome : nome;
      const resultado = await azura("POST", S + "/files", { path: destino, file: buf.toString("base64") });
      invalidarCacheBiblioteca(); /* pedido ja acha a musica recem-enviada */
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


    /* ===== Vídeo parte 1+2: ações rápidas, streaming, AutoDJ, players ===== */

    /* Recarregar playlist: um clique, reinicia o AutoDJ (relê playlists) */
    if (rota === "/painel/api/recarregar-playlist" && req.method === "POST") {
      await azura("POST", S + "/backend/restart");
      logPainel("Playlist do AutoDJ recarregada pelo painel.");
      return json(res, 200, { ok: true, mensagem: "Tudo certo! Playlist do AutoDJ recarregada com sucesso." });
    }

    /* Proteção contra flood: um clique liga/desliga no servidor */
    if (rota === "/painel/api/protecao-flood" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const ativo = b.ativo === undefined ? !dados.flood.ativo : !!b.ativo;
      dados.flood = { ativo, aplicado: false, erroAplicacao: null, atualizadoEm: new Date().toISOString() };
      try {
        const conferido = await atualizarPerfilEstacao(estacao => {
          const atuais = estacao.frontend_config.banned_user_agents || dados.protecao.navegadoresBloqueados || "";
          estacao.frontend_config.banned_user_agents = comFlood(atuais, ativo) || null;
        });
        const noServidor = String(configFrontend(conferido.estacao).banned_user_agents || "");
        dados.flood.aplicado = ativo
          ? FLOOD_UAS.every(u => noServidor.split(/\r?\n/).map(x => x.trim()).includes(u))
          : !FLOOD_UAS.some(u => noServidor.split(/\r?\n/).map(x => x.trim()).includes(u));
        if (!dados.flood.aplicado) dados.flood.erroAplicacao = "O servidor aceitou salvar, mas a conferência veio diferente.";
      } catch (e) { dados.flood.erroAplicacao = e.message; }
      salvarStreaming(dados);
      logPainel("Proteção contra flood " + (ativo ? "ativada" : "desativada") + (dados.flood.aplicado ? " no servidor." : " (ainda não aplicada)."));
      return json(res, 200, { ok: true, flood: dados.flood,
        mensagem: dados.flood.aplicado
          ? (ativo ? "Tudo certo! Proteção contra flood ativada com sucesso." : "Tudo certo! Proteção contra flood desativada com sucesso.")
          : "Escolha salva no painel, mas ainda não aplicada no servidor: " + (dados.flood.erroAplicacao || "tente de novo.") });
    }

    /* Trocar playlist: liga a escolhida e desliga as outras da grade,
       guardando como estava para voltar. Hora certa/vinhetas/comerciais
       (uma a cada X) não são tocadas. */
    if (rota === "/painel/api/trocar-playlist" && req.method === "GET") {
      const lista = await listarPlaylists();
      let atualNome = null;
      try {
        const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
          { signal: AbortSignal.timeout(10000) });
        if (r.ok) { const d = await r.json(); atualNome = d.now_playing && d.now_playing.playlist || null; }
      } catch {}
      const dados = lerStreaming();
      return json(res, 200, {
        atual: atualNome,
        manual: dados.trocaPlaylist || null,
        playlists: lista.filter(p => (p.type || "default") === "default" && (p.num_songs || 0) > 0)
          .map(p => ({ id: p.id, nome: p.name, faixas: p.num_songs || 0, ligada: !!p.is_enabled,
            ordem: p.order || "shuffle", agendada: !!(p.schedule_items && p.schedule_items.length) }))
      });
    }
    if (rota === "/painel/api/trocar-playlist" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id || b.playlistId);
      const ordem = ["sequential", "sequencial"].includes(b.ordem) ? "sequential" : "shuffle";
      const lista = await listarPlaylists();
      const escolhida = lista.find(p => p.id === id);
      if (!escolhida) return json(res, 404, { erro: "Playlist não encontrada no servidor." });
      if ((escolhida.type || "default") !== "default")
        return json(res, 400, { erro: "Essa playlist entra sozinha no ciclo (hora certa/vinheta/comercial). Escolha uma playlist de músicas." });
      const daGrade = lista.filter(p => (p.type || "default") === "default");
      const dados = lerStreaming();
      if (!dados.trocaPlaylist)
        dados.trocaPlaylist = { anteriores: daGrade.map(p => ({ id: p.id, ligada: !!p.is_enabled })) };
      dados.trocaPlaylist.escolhida = { id: escolhida.id, nome: escolhida.name };
      dados.trocaPlaylist.quando = new Date().toISOString();
      const falhas = [];
      for (const p of daGrade) {
        try {
          await atualizarPlaylist(p.id, p.id === id
            ? { is_enabled: true, order: ordem }
            : { is_enabled: false });
        } catch (e) { falhas.push(p.name + ": " + e.message); }
      }
      salvarStreaming(dados);
      if (falhas.length)
        return json(res, 502, { erro: "Troquei parte das playlists, mas falhou: " + falhas.join(" · ") });
      try { await azura("POST", S + "/backend/restart"); } catch {}
      logPainel("Playlist trocada na mão para \"" + escolhida.name + "\" (" + (ordem === "shuffle" ? "misturando" : "na ordem") + ").");
      return json(res, 200, { ok: true,
        mensagem: "Tudo certo! Agora quem toca é \"" + escolhida.name + "\". Para voltar à grade automática, use Trocar Playlist → Voltar para a grade." });
    }
    if (rota === "/painel/api/voltar-grade" && req.method === "POST") {
      const dados = lerStreaming();
      if (!dados.trocaPlaylist || !dados.trocaPlaylist.anteriores)
        return json(res, 409, { erro: "Não há troca manual guardada. A grade já está como estava." });
      const falhas = [];
      for (const a of dados.trocaPlaylist.anteriores) {
        try { await atualizarPlaylist(a.id, { is_enabled: !!a.ligada }); }
        catch (e) { falhas.push(e.message); }
      }
      if (falhas.length) return json(res, 502, { erro: "Não consegui restaurar tudo: " + falhas.join(" · ") });
      dados.trocaPlaylist = null;
      salvarStreaming(dados);
      try { await azura("POST", S + "/backend/restart"); } catch {}
      logPainel("Grade automática restaurada pelo painel.");
      return json(res, 200, { ok: true, mensagem: "Tudo certo! Grade automática de volta, do jeito que estava." });
    }

    /* Fila do AutoDJ (AutoDJ ao vivo) */
    if (rota === "/painel/api/fila" && req.method === "GET") {
      const fila = await azura("GET", S + "/queue");
      const itens = Array.isArray(fila) ? fila : (fila.rows || fila.items || []);
      return json(res, 200, { fila: itens.slice(0, 20).map(i => ({
        id: i.id,
        titulo: (i.song && i.song.title) || i.title || "—",
        artista: (i.song && i.song.artist) || i.artist || "",
        playlist: i.playlist || null,
        quando: i.timestamp_cued || i.cued_at || null
      })) });
    }

    /* MultiPoint: pontos (mounts) reais do servidor */
    if (rota === "/painel/api/multipoint" && req.method === "GET") {
      let mounts = null, erro = null;
      try { mounts = await azura("GET", S + "/mounts"); }
      catch (e) { erro = e.message; }
      if (!Array.isArray(mounts)) {
        try {
          const e = await azura("GET", S);
          mounts = Array.isArray(e.mounts) ? e.mounts : [];
        } catch (e2) { if (!erro) erro = e2.message; mounts = []; }
      }
      const pontos = mounts.map(m => ({
        id: m.id || null,
        nome: m.name || "/radio.mp3",
        apelido: m.display_name || m.name || "Ponto principal",
        formato: String(m.autodj_format || m.format || "mp3").toUpperCase(),
        bitrate: m.autodj_bitrate || m.bitrate || null,
        padrao: !!m.is_default,
        ouvintes: (m.listeners && (m.listeners.current ?? m.listeners.total)) ?? null,
        url: m.url || (AZURA_URL + "/listen/" + SHORT_NAME + (m.name || "/radio.mp3"))
      }));
      let limite = null;
      try {
        const perfil = await lerPerfilEstacao();
        const ml = Number(configFrontend(perfil.estacao).max_listeners);
        if (Number.isFinite(ml) && ml > 0) limite = ml;
      } catch {}
      return json(res, 200, { pontos, limite, erro });
    }
    if (rota === "/painel/api/multipoint" && req.method === "POST") {
      const b = await lerJSON(req);
      let nome = textoLimpo(b.nome, 60).toLowerCase().replace(/\s+/g, "-");
      if (!nome.startsWith("/")) nome = "/" + nome;
      if (!/^\/[a-z0-9][a-z0-9._-]*\.(mp3|aac|ogg)$/.test(nome))
        return json(res, 400, { erro: "Nome do ponto inválido. Use algo como /radio-64.mp3 (letras, números e hífen, terminando em .mp3, .aac ou .ogg)." });
      const formato = ["mp3", "aac", "ogg"].includes(b.formato) ? b.formato : "mp3";
      const bitrate = [32, 48, 64, 96, 128, 192, 256, 320].includes(Number(b.bitrate)) ? Number(b.bitrate) : 64;
      const criado = await azura("POST", S + "/mounts", {
        name: nome, display_name: textoLimpo(b.apelido, 60) || nome,
        is_visible_on_public_pages: true, is_default: false,
        enable_autodj: true, autodj_format: formato, autodj_bitrate: bitrate,
        fallback_mount: "", relay_url: "", max_listener_duration: 0, authhash: ""
      });
      logPainel("Novo ponto MultiPoint criado: " + nome + " (" + formato.toUpperCase() + " " + bitrate + " Kbps).");
      return json(res, 201, { ok: true, ponto: criado,
        mensagem: "Tudo certo! Ponto " + nome + " criado (" + formato.toUpperCase() + " " + bitrate + " Kbps). Se não aparecer na hora, reinicie o streaming." });
    }

    /* Sala de convidados: código/link de convite + contadores reais */
    if (rota === "/painel/api/sala-convidados" && req.method === "GET") {
      const dados = lerStreaming();
      if (!dados.sala.codigo) {
        dados.sala.codigo = crypto.randomBytes(4).toString("hex").toUpperCase();
        salvarStreaming(dados);
      }
      const link = origemDoPedido(req) + "/painel/convidados?codigo=" + dados.sala.codigo;
      return json(res, 200, { sala: { ...dados.sala, link }, link });
    }
    if (rota === "/painel/api/sala-convidados" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      if (["gerar-codigo", "novo-codigo"].includes(b.acao) || !dados.sala.codigo) {
        dados.sala.codigo = crypto.randomBytes(4).toString("hex").toUpperCase();
        dados.sala.eventos = [{ quando: new Date().toISOString(), texto: "Novo link de convite gerado" },
          ...(dados.sala.eventos || [])].slice(0, 50);
      }
      if (["abrir-console", "abrir"].includes(b.acao)) {
        dados.sala.sessoes = (dados.sala.sessoes || 0) + 1;
        dados.sala.eventos = [{ quando: new Date().toISOString(), texto: "Console da sala aberto pelo Alex" },
          ...(dados.sala.eventos || [])].slice(0, 50);
      }
      if (b.limite !== undefined) {
        const limite = Number(b.limite);
        if (Number.isInteger(limite) && limite >= 1 && limite <= 50) dados.sala.limite = limite;
      }
      salvarStreaming(dados);
      const link = origemDoPedido(req) + "/painel/convidados?codigo=" + dados.sala.codigo;
      return json(res, 200, { ok: true, sala: { ...dados.sala, link }, link,
        mensagem: ["gerar-codigo", "novo-codigo"].includes(b.acao) ? "Link de convite novo gerado. O antigo parou de valer."
          : ["abrir-console", "abrir"].includes(b.acao) ? "Console da sala aberto. Mande o link para o convidado."
          : "Sala atualizada." });
    }

    /* Configurações da rádio: informações reais + abas */
    if (rota === "/painel/api/configuracoes-radio" && req.method === "GET") {
      const dados = lerStreaming();
      let estacao = null, erro = null;
      try { estacao = (await lerPerfilEstacao()).estacao; }
      catch (e) { erro = e.message; }
      return json(res, 200, {
        erro,
        radio: {
          nome: estacao ? (estacao.name || "") : "Radiooliveira2015",
          descricao: estacao ? (estacao.description || "") : "",
          genero: estacao ? (estacao.genre || "") : "",
          site: estacao ? (estacao.url || "") : "https://radiooliveira2015.com.br",
          email: dados.configRadio.email || "",
          fuso: estacao ? (estacao.timezone || "America/Sao_Paulo") : "America/Sao_Paulo",
          frontend: estacao ? (estacao.frontend_type || "icecast") : "icecast",
          backend: estacao ? (estacao.backend_type || "liquidsoap") : "liquidsoap",
          hls: estacao && estacao.enable_hls !== undefined ? !!estacao.enable_hls : !!dados.configRadio.hls,
          hlsAplicado: !!(estacao && estacao.enable_hls !== undefined),
          monitoramento: dados.configRadio.monitoramento !== false
        },
        app: lerApp()
      });
    }
    if (rota === "/painel/api/configuracoes-radio" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const nome = textoLimpo(b.nome, 80);
      if (!nome) return json(res, 400, { erro: "Dê um nome para a rádio." });
      const email = textoLimpo(b.email, 120);
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
        return json(res, 400, { erro: "Confira o e-mail: parece faltar o @ ou o domínio." });
      const site = textoLimpo(b.site, 200);
      if (site && !urlPublicaSegura(site)) return json(res, 400, { erro: "Confira a URL do site (começando com https://)." });
      dados.configRadio = Object.assign({}, dados.configRadio, {
        email, hls: !!b.hls, monitoramento: b.monitoramento !== false,
        atualizadoEm: new Date().toISOString()
      });
      let aplicado = false, erroAplicacao = null, hlsAplicado = false;
      try {
        const conferido = await atualizarPerfilEstacao(estacao => {
          estacao.name = nome;
          estacao.description = textoLimpo(b.descricao, 300);
          estacao.genre = textoLimpo(b.genero, 80);
          estacao.url = site;
          if (estacao.enable_hls !== undefined) estacao.enable_hls = !!b.hls;
        });
        aplicado = String(conferido.estacao.name || "").trim() === nome;
        hlsAplicado = conferido.estacao.enable_hls !== undefined;
        if (!aplicado) erroAplicacao = "O servidor aceitou salvar, mas o nome conferido veio diferente.";
      } catch (e) { erroAplicacao = e.message; }
      dados.configRadio.hlsAplicado = hlsAplicado;
      salvarStreaming(dados);
      logPainel("Configurações da rádio salvas" + (aplicado ? " e aplicadas no servidor." : " (ainda não aplicadas)."));
      return json(res, 200, { ok: true, aplicado, hlsAplicado,
        mensagem: aplicado
          ? "Tudo certo! Informações da rádio salvas no servidor." + (b.hls && !hlsAplicado ? " O HLS ficou só anotado aqui: este servidor não expôs essa chave." : "")
          : "Salvo no painel, mas ainda não aplicado no servidor: " + (erroAplicacao || "tente de novo.") });
    }
    if (rota === "/painel/api/trocar-senha-painel" && req.method === "POST") {
      const b = await lerJSON(req);
      if (!db.conta || !conferirSenha(String(b.atual || ""), db.conta.senhaHash))
        return json(res, 403, { erro: "Senha atual errada. Confira e tente de novo." });
      const nova = String(b.nova || "");
      if (nova.length < 6) return json(res, 400, { erro: "A nova senha precisa de pelo menos 6 caracteres." });
      db.conta.senhaHash = hashSenha(nova);
      salvarDB(db);
      logPainel("Senha do painel trocada.");
      return json(res, 200, { ok: true, mensagem: "Tudo certo! Senha do painel trocada." });
    }

    /* Relay: origem remota salva + playlist remota no servidor */
    if (rota === "/painel/api/relay" && req.method === "GET") {
      const dados = lerStreaming();
      const relay = dados.relay;
      let conexao = null;
      if (relay.monitorar && relay.url) {
        const u = urlPublicaSegura(relay.url);
        if (!u) conexao = { ok: false, texto: "Endereço de origem inválido ou interno." };
        else {
          try {
            const r = await fetch(u, { method: "GET", signal: AbortSignal.timeout(8000),
              headers: { "Icy-MetaData": "0", "Range": "bytes=0-1023" } });
            try { await r.body.cancel(); } catch {}
            conexao = { ok: r.ok || r.status === 206,
              texto: (r.ok || r.status === 206) ? "Origem respondeu (" + r.status + ")." : "Origem respondeu com erro " + r.status + "." };
          } catch { conexao = { ok: false, texto: "Origem não respondeu agora." }; }
        }
      }
      return json(res, 200, { relay, conexao });
    }
    if (rota === "/painel/api/relay" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const ip = textoLimpo(b.ip, 120), porta = textoLimpo(b.porta, 10), mount = textoLimpo(b.mount, 120);
      let url = textoLimpo(b.url, 300);
      if (!url && ip) {
        const host = ip.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        url = "http://" + host + (porta ? ":" + porta.replace(/\D/g, "") : "") +
          (mount ? (mount.startsWith("/") ? mount : "/" + mount) : "/");
      }
      const relay = { ativo: !!b.ativo, monitorar: !!b.monitorar, ip, porta, mount, url,
        aplicado: false, erroAplicacao: null, atualizadoEm: new Date().toISOString() };
      if (relay.ativo && !urlPublicaSegura(url))
        return json(res, 400, { erro: "Para ativar o Relay, informe um endereço público válido da origem (IP/servidor, porta e mount, ou a URL completa http/https)." });
      try {
        const lista = await listarPlaylists();
        let pl = lista.find(p => /^relay ro2015$/i.test(String(p.name || "").trim()));
        if (!pl && (relay.ativo || url)) {
          pl = await azura("POST", S + "/playlists", { name: "Relay RO2015" });
        }
        if (pl) {
          await atualizarPlaylist(pl.id, {
            source: "remote_url", remote_url: url || null, remote_type: "stream",
            remote_buffer: 5, is_enabled: relay.ativo, type: "default"
          });
          relay.aplicado = true;
        } else relay.aplicado = !relay.ativo;
      } catch (e) { relay.erroAplicacao = e.message; }
      dados.relay = relay;
      salvarStreaming(dados);
      logPainel("Relay " + (relay.ativo ? "ativado" : "desativado") + (relay.aplicado ? " no servidor." : " (ainda não aplicado)."));
      return json(res, 200, { ok: true, relay,
        mensagem: relay.aplicado
          ? (relay.ativo
              ? "Tudo certo! Relay salvo e ligado no servidor como playlist remota. Confira no ouvido: se a origem cair, volte aqui e desligue."
              : "Tudo certo! Relay desligado no servidor. Quem toca é o seu AutoDJ.")
          : "Relay salvo no painel, mas ainda não aplicado no servidor: " + (relay.erroAplicacao || "tente de novo.") });
    }

    /* Enfileirar uma faixa (disparar conteúdo / spots gravados) */
    async function enfileirar(mediaId) {
      return enfileirarMedia({ id: mediaId });
    }
    async function arquivoPorNome(pasta, nome) {
      const q = pasta ? "?currentDirectory=" + encodeURIComponent(pasta) : "";
      const d = await azura("GET", S + "/files/list" + q);
      const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
      return itens.find(i => String(i.path || i.name || "").toLowerCase().endsWith("/" + nome.toLowerCase()) ||
        String(i.name || "").toLowerCase() === nome.toLowerCase()) || null;
    }

    /* Disparar conteúdo + agendamentos */
    if (rota === "/painel/api/disparar" && req.method === "GET") {
      const dados = lerStreaming();
      let pastas = [], playlists = [];
      try {
        const d = await azura("GET", S + "/files/directories");
        const linhas = Array.isArray(d) ? d : (d.rows || d.directories || d.items || []);
        pastas = linhas.map(x => typeof x === "string" ? x : (x.path || x.name)).filter(Boolean);
      } catch {}
      try { playlists = (await listarPlaylists()).map(p => ({ id: p.id, nome: p.name, faixas: p.num_songs || 0 })); } catch {}
      const agendados = dados.disparos.filter(d => d.quando && d.estado === "agendado")
        .map(d => ({ ...d, rotulo: d.rotulo || d.texto || d.tipo }));
      return json(res, 200, { pastas: pastas.map(nome => ({ nome })), playlists,
        agendados, agendamentos: agendados,
        historico: dados.disparos.slice(0, 20).map(d => ({ ...d, rotulo: d.rotulo || d.texto || d.tipo })) });
    }
    if (rota === "/painel/api/disparar" && req.method === "POST") {
      const b = await lerJSON(req);
      const tipo = ["texto", "musica", "hora-certa", "youtube", "audio"].includes(b.tipo) ? b.tipo : "texto";
      const dados = lerStreaming();
      const item = { id: novoId(), tipo, texto: textoLimpo(b.texto, tipo === "texto" ? 300 : 500),
        voz: textoLimpo(b.voz, 80), velocidade: Number(b.velocidade) || 1,
        arquivoId: Number(b.arquivoId) || null, link: textoLimpo(b.link, 300),
        rotulo: textoLimpo(b.rotulo, 120),
        quando: b.quando ? String(b.quando) : null, estado: "agendado",
        criadoEm: new Date().toISOString(), resultado: null };
      const executar = async () => {
        if (tipo === "musica" || tipo === "audio") {
          if (!item.arquivoId) throw new Error("Escolha o arquivo que vai tocar.");
          await enfileirar(item.arquivoId);
          return "Arquivo colocado na fila: toca depois da música atual.";
        }
        if (tipo === "hora-certa") {
          const hora = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false })
            .format(new Date()).padStart(2, "0");
          const arq = await arquivoPorNome("hora-certa", "hora-" + hora + ".mp3");
          if (!arq || !arq.id) throw new Error("Não achei o arquivo hora-" + hora + ".mp3 na pasta hora-certa do servidor.");
          await enfileirar(arq.id);
          return "Hora certa das " + hora + "h colocada na fila: fala depois da música atual.";
        }
        if (tipo === "youtube")
          throw new Error("Link de vídeo não toca direto no AutoDJ. Baixe só o que você tem direito de usar e envie o áudio em Música FTP.");
        if (tipo === "texto") {
          if (!item.texto) throw new Error("Escreva a mensagem primeiro.");
          if (item.texto.length > 300)
            throw new Error("A mensagem pode ter no máximo 300 caracteres.");
          const gerado = await dispararTextoFalado(item.texto);
          item.arquivoId = gerado.arquivoId;
          return "Mensagem gerada na voz de locutor e colocada na fila: fala depois da fila atual.";
        }
        throw new Error("Tipo de disparo desconhecido.");
      };
      if (item.quando && new Date(item.quando).getTime() > Date.now() + 30000) {
        dados.disparos.unshift(item);
        dados.disparos = dados.disparos.slice(0, 100);
        salvarStreaming(dados);
        return json(res, 201, { ok: true, item,
          mensagem: "Agendado para " + new Date(item.quando).toLocaleString("pt-BR") + ". Na hora, o painel coloca na fila." });
      }
      try {
        item.resultado = await executar();
        item.estado = "feito";
        dados.disparos.unshift(item);
        dados.disparos = dados.disparos.slice(0, 100);
        salvarStreaming(dados);
        logPainel("Conteúdo disparado (" + tipo + ").");
        return json(res, 200, { ok: true, item, mensagem: "Tudo certo! " + item.resultado });
      } catch (e) {
        item.estado = "erro"; item.resultado = e.message;
        dados.disparos.unshift(item);
        dados.disparos = dados.disparos.slice(0, 100);
        salvarStreaming(dados);
        return json(res, 422, { erro: e.message, item });
      }
    }
    if (rota === "/painel/api/disparar/cancelar" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      dados.disparos = dados.disparos.filter(d => d.id !== b.id);
      salvarStreaming(dados);
      return json(res, 200, { ok: true, mensagem: "Agendamento cancelado." });
    }

    /* Spots e projetos do estúdio: textos salvos de verdade */
    if (rota === "/painel/api/spots" && req.method === "GET") {
      const dados = lerStreaming();
      return json(res, 200, { spots: dados.spots, projetos: dados.projetos });
    }
    if (rota === "/painel/api/spots" && req.method === "POST") {
      const b = await lerJSON(req);
      const texto = textoLimpo(b.texto, 1000);
      if (!texto && !b.nome) return json(res, 400, { erro: "Escreva o texto do spot." });
      const dados = lerStreaming();
      const spot = { id: novoId(), nome: textoLimpo(b.nome, 80) || texto.slice(0, 42),
        tipo: textoLimpo(b.tipo, 40) || "Locutor único", texto,
        voz: textoLimpo(b.voz, 80), velocidade: Number(b.velocidade) || 1,
        fundo: textoLimpo(b.fundo, 80), arquivoId: Number(b.arquivoId) || null,
        criadoEm: new Date().toISOString() };
      dados.spots.unshift(spot);
      dados.spots = dados.spots.slice(0, 100);
      salvarStreaming(dados);
      logPainel("Spot salvo na biblioteca: \"" + spot.nome + "\".");
      return json(res, 201, { ok: true, spot, mensagem: "Tudo certo! Spot salvo na sua biblioteca." });
    }
    if (rota === "/painel/api/spots/apagar" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      dados.spots = dados.spots.filter(x => x.id !== b.id);
      salvarStreaming(dados);
      return json(res, 200, { ok: true, mensagem: "Spot apagado da biblioteca." });
    }
    if (rota === "/painel/api/projetos-spot" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const projeto = { id: b.id || novoId(), nome: textoLimpo(b.nome, 80) || "Projeto sem nome",
        comeco: textoLimpo(b.comeco, 40),
        faixas: Array.isArray(b.faixas) ? b.faixas.slice(0, 30).map(f => ({
          tipo: textoLimpo(f.tipo, 30), texto: textoLimpo(f.texto, 500),
          inicio: Math.max(0, Number(f.inicio) || 0), duracao: Math.max(1, Number(f.duracao) || 5)
        })) : [],
        atualizadoEm: new Date().toISOString() };
      dados.projetos = [projeto, ...dados.projetos.filter(x => x.id !== projeto.id)].slice(0, 50);
      salvarStreaming(dados);
      return json(res, 201, { ok: true, projeto, mensagem: "Tudo certo! Projeto salvo no Estúdio de Spots." });
    }

    /* Preferências do painel, player e widgets (salvos de verdade) */
    if (rota === "/painel/api/preferencias" && req.method === "GET") {
      const dados = lerStreaming();
      return json(res, 200, { preferencias: dados.preferencias, player: dados.player,
        widgets: dados.widgets,
        conta: db.conta ? { porta: db.conta.porta, criadaEm: db.conta.criadaEm || null } : null });
    }
    if (rota === "/painel/api/preferencias" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      if (b.preferencias) {
        const p = b.preferencias;
        dados.preferencias = Object.assign({}, dados.preferencias, {
          telaInicial: p.telaInicial === "ouvintes" ? "ouvintes"
            : ["inicio", "dashboard"].includes(p.telaInicial) ? "inicio" : dados.preferencias.telaInicial,
          mostrarAtalho: (p.mostrarAtalho ?? p.atalho) !== false,
          idioma: "pt-BR", fuso: "America/Sao_Paulo",
          notificacoes: Object.assign({}, dados.preferencias.notificacoes,
            p.notificacoes && typeof p.notificacoes === "object" ? {
              pedidos: p.notificacoes.pedidos !== false,
              recados: p.notificacoes.recados !== false
            } : {}),
          personalizacao: Object.assign({}, dados.preferencias.personalizacao,
            p.personalizacao && typeof p.personalizacao === "object" ? {
              tema: p.personalizacao.tema === "escuro" ? "escuro" : "claro",
              compacto: p.personalizacao.compacto === true
            } : {})
        });
      }
      if (b.player) dados.player = Object.assign({}, dados.player, {
        modelo: textoLimpo(b.player.modelo, 30) || dados.player.modelo,
        cor: corValida(b.player.cor, dados.player.cor),
        popup: !!b.player.popup, responsivo: b.player.responsivo !== false,
        autoplay: false, redes: b.player.redes !== false,
        posicao: ["topo", "rodape"].includes(b.player.posicao) ? b.player.posicao
          : (dados.player.posicao === "topo" ? "topo" : "rodape")
      });
      if (b.widgets) dados.widgets = Object.assign({}, dados.widgets, {
        tipo: textoLimpo(b.widgets.tipo, 30) || dados.widgets.tipo,
        cor: corValida(b.widgets.cor, dados.widgets.cor),
        titulo: b.widgets.titulo !== false, logo: b.widgets.logo !== false,
        mostrar: Object.assign({}, dados.widgets.mostrar, b.widgets.mostrar || {})
      });
      salvarStreaming(dados);
      return json(res, 200, { ok: true, preferencias: dados.preferencias, player: dados.player,
        widgets: dados.widgets, mensagem: "Tudo certo! Preferências salvas." });
    }
    /* Trocar o e-mail/porta de entrada do painel (com a senha atual) */
    if (rota === "/painel/api/conta-email" && req.method === "POST") {
      const b = await lerJSON(req);
      if (!db.conta || !conferirSenha(String(b.senhaAtual || ""), db.conta.senhaHash))
        return json(res, 403, { erro: "Senha atual errada. Confira e tente de novo." });
      const email = textoLimpo(b.email, 120).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json(res, 400, { erro: "Escreva um e-mail válido para entrar no painel." });
      db.conta.porta = email;
      salvarDB(db);
      logPainel("E-mail de entrada do painel trocado.");
      return json(res, 200, { ok: true, conta: { porta: email },
        mensagem: "E-mail de entrada trocado. Na próxima vez, entre com " + email + " e a mesma senha." });
    }

    /* Analytics dos players: reações reais + pedidos + audiência */
    if (rota === "/painel/api/analytics-players" && req.method === "GET") {
      const dados = lerStreaming();
      const musicas = Object.entries(dados.reacoes).map(([musica, r]) => ({ musica, ...r }));
      const totais = musicas.reduce((t, m) => ({
        curtidas: t.curtidas + (m.curtidas || 0),
        naoCurtidas: t.naoCurtidas + (m.naoCurtidas || 0),
        compartilhamentos: t.compartilhamentos + (m.compartilhamentos || 0)
      }), { curtidas: 0, naoCurtidas: 0, compartilhamentos: 0 });
      const ouvintes = await ouvintesPorPais();
      return json(res, 200, { totais, musicas,
        maisCurtidas: [...musicas].sort((a, b) => b.curtidas - a.curtidas).slice(0, 5),
        maisRejeitadas: [...musicas].sort((a, b) => b.naoCurtidas - a.naoCurtidas).slice(0, 5),
        paises: ouvintes.paises, ouvintesAgora: ouvintes.total });
    }

    /* Baixar músicas: opções, busca licenciada e importação */
    if (rota === "/painel/api/baixar-musicas/opcoes" && req.method === "GET") {
      const [{ pastas }, playlists] = await Promise.all([
        listarPastasBiblioteca(), listarPlaylists()]);
      return json(res, 200, { ok: true,
        pastas: [...new Set(pastas)].filter(p =>
          !/^(hora-certa|vinhetas|disparos)/i.test(p)).sort((a,b)=>a.localeCompare(b,"pt-BR")),
        playlists: playlists.filter(p =>
          !RE_HORA_CERTA.test(String(p.name || "")) &&
          !/^(vinhetas|disparos de texto)$/i.test(String(p.name || "").trim()))
          .map(p => ({ id: Number(p.id), nome: String(p.name || ""), ligada: !!p.is_enabled }))
          .sort((a,b)=>a.nome.localeCompare(b.nome,"pt-BR")) });
    }
    if (rota === "/painel/api/baixar-musicas/buscar" && req.method === "POST") {
      const b = await lerJSON(req);
      try {
        const r = await buscarMusicasLicenciadas(b.termo);
        return json(res, 200, { ok: true, ...r,
          mensagem: r.itens.length
            ? "Achei " + r.itens.length + " música(s) licenciada(s). Toque em ▶ Ouvir para escutar antes, confira artista, título e licença, marque e importe."
            : "Não achei música licenciada com esse nome. Tente só o cantor, só o título, ou cole um link direto do MP3 seu/liberado." });
      } catch (e) { return json(res, e.status || 502, { erro: e.message }); }
    }
    if (rota === "/painel/api/baixar-musicas/importar" && req.method === "POST") {
      const b = await lerJSON(req);
      const item = b.item && typeof b.item === "object" ? b.item : b;
      if (item.fonte && item.fonte !== "link direto" &&
          !licencaBuscaPermitida(item.licenca, item.licencaUrl))
        return json(res, 400, { erro: "Essa música não mostra licença liberada para uso comercial. Não importei." });
      try {
        const r = await importarAudioUrl({ url: item.url, titulo: item.titulo,
          artista: item.artista, extensao: item.extensao, fonte: item.fonte,
          pasta: b.pasta, playlistId: b.playlistId });
        return json(res, 201, r);
      } catch (e) { return json(res, e.status || 502, { erro: e.message }); }
    }

    /* Utilitários: link MP3 direto, FTP, renomear e operações em massa */
    if (rota === "/painel/api/utilitario-link-mp3" && req.method === "POST") {
      const b = await lerJSON(req);
      try {
        const r = await importarAudioUrl({ url: b.url, titulo: b.titulo,
          artista: b.artista, pasta: b.pasta, playlistId: b.playlistId,
          fonte: "link direto" });
        return json(res, 201, r);
      } catch (e) { return json(res, e.status || 400, { erro: e.message }); }
    }
    if (rota === "/painel/api/utilitario-ftp" && req.method === "POST") {
      const b = await lerJSON(req);
      const acao = b.acao === "importar" ? "importar" : "testar";
      const ftp = ftpSessao(b);
      try {
        await ftp.conectar();
        if (acao === "testar") {
          const itens = await ftp.listar();
          return json(res, 200, { ok: true, itens,
            mensagem: "Conexão deu certo! Achei " + itens.length + " item(ns) nessa pasta. Marque os áudios e toque em Importar marcados." });
        }
        const nomes = (Array.isArray(b.arquivos) ? b.arquivos : [])
          .map(x => textoLimpo(x, 300)).filter(Boolean).slice(0, 20);
        if (!nomes.length) return json(res, 400, { erro: "Marque pelo menos um áudio da lista para importar." });
        if (!nomes.every(n => /\.(mp3|m4a|aac|ogg|flac|wav)$/i.test(n)))
          return json(res, 400, { erro: "Só importo arquivos de áudio (MP3, M4A, AAC, OGG, FLAC ou WAV)." });
        const pastaDestino = pastaSegura(b.pastaDestino);
        const resultados = [];
        for (const nome of nomes) {
          try {
            const buf = await ftp.baixar(nome, MAX_UPLOAD);
            if (!buf.length) throw new Error("arquivo vazio no FTP de origem");
            const base = path.basename(nome);
            const destino = pastaDestino ? pastaDestino + "/" + base : base;
            await azura("POST", S + "/files", { path: destino, file: buf.toString("base64") });
            resultados.push({ nome, ok: true });
          } catch (e) { resultados.push({ nome, ok: false, erro: e.message }); }
        }
        const okQtd = resultados.filter(r => r.ok).length;
        if (okQtd) invalidarCacheBiblioteca();
        logPainel("Importação de FTP: " + okQtd + " de " + nomes.length + " arquivo(s).");
        return json(res, 200, { ok: okQtd > 0, resultados,
          mensagem: okQtd + " de " + nomes.length + " arquivo(s) importado(s) para a sua biblioteca" +
            (pastaDestino ? " na pasta \"" + pastaDestino + "\"" : "") + "." +
            (okQtd < nomes.length ? " Veja o erro de cada um na lista." : "") });
      } catch (e) {
        return json(res, 400, { erro: e.message });
      } finally { ftp.fechar(); }
    }
    /* Limpar nomes: prévia classificada (seguros, recuperados do
       arquivo/pasta e conferir sem sugestão), aplicar cada grupo com
       backup empilhado (desfazer volta a última limpeza) e nunca
       renomear arquivo. */
    if (rota === "/painel/api/limpar-nomes" && req.method === "POST") {
      const b = await lerJSON(req);
      const acao = textoLimpo(b.acao, 30) || "previa";
      /* Backup antigo (uma limpeza) e novo (pilha de limpezas). */
      const lerHistorico = () => {
        try {
          const bk = JSON.parse(fs.readFileSync(LIMPAR_NOMES_BACKUP, "utf8"));
          if (Array.isArray(bk.historico)) return bk.historico.filter(x => x && !x.desfeito);
          return bk && !bk.desfeito && (bk.itens || []).length ? [bk] : [];
        } catch { return []; }
      };
      const gravarHistorico = historico =>
        fs.writeFileSync(LIMPAR_NOMES_BACKUP, JSON.stringify({ historico }, null, 2));
      const backupAtual = () => {
        const historico = lerHistorico();
        const ultimo = historico[historico.length - 1];
        return ultimo ? { quando: ultimo.quando, qtd: (ultimo.itens || []).length,
          tipo: ultimo.tipo || "seguros", limpezas: historico.length } : null;
      };
      if (acao === "status")
        return json(res, 200, { ok: true, backup: backupAtual() });
      if (acao === "desfazer") {
        if (b.confirmar !== true)
          return json(res, 400, { erro: "Confirme para desfazer e voltar os nomes de antes." });
        const historico = lerHistorico();
        const bk = historico.pop();
        if (!bk || !(bk.itens || []).length)
          return json(res, 409, { erro: "Não há limpeza para desfazer." });
        let restaurados = 0; const falhas = [];
        let indice = 0;
        await Promise.all(Array.from({ length: Math.min(6, bk.itens.length) }, async () => {
          while (indice < bk.itens.length) {
            const item = bk.itens[indice++];
            try {
              await aplicarMetadados(item.id, { artist: item.antes.artista, title: item.antes.titulo });
              restaurados++;
            } catch (e) { falhas.push({ arquivo: item.arquivo, erro: e.message }); }
          }
        }));
        gravarHistorico(historico);
        logPainel("Limpar nomes desfeito: " + restaurados + " nome(s) restaurado(s).");
        return json(res, 200, { ok: restaurados > 0, restaurados, falhas: falhas.slice(0, 20),
          backup: backupAtual(),
          mensagem: restaurados + " nome(s) voltaram a ser como estavam antes da última limpeza." +
            (falhas.length ? " " + falhas.length + " falharam." : "") +
            (historico.length ? " Ainda há " + historico.length + " limpeza(s) anterior(es) para desfazer." : "") });
      }
      const { itens, completa } = await varrerBibliotecaLimpeza();
      const { classificados, resumo } = previaLimpezaNomes(itens);
      if (acao === "previa") {
        const amostra = c => classificados.filter(x => x.classe === c).slice(0, 80);
        return json(res, 200, { ok: true, resumo, completa,
          seguro: amostra("seguro"), recuperado: amostra("recuperado"),
          conferir: amostra("conferir"), backup: backupAtual(),
          mensagem: "Achei " + resumo.seguro + " nome(s) seguros para arrumar, " +
            resumo.recuperado + " recuperados do nome do arquivo/pasta, " +
            resumo.conferir + " sem sugestão segura (não serão mexidos), " +
            resumo.certo + " já certos e " + resumo.excluido +
            " fora da limpeza (hora certa/vinheta/comercial)." +
            (completa ? "" : " Atenção: não consegui listar todas as pastas.") });
      }
      if (acao === "aplicar" || acao === "aplicar-recuperados") {
        const recuperados = acao === "aplicar-recuperados";
        const classe = recuperados ? "recuperado" : "seguro";
        const rotulo = recuperados ? "recuperados do arquivo/pasta" : "seguros";
        if (b.confirmar !== true)
          return json(res, 400, { erro: "Confirme para aplicar os nomes " + rotulo + "." });
        /* Recalcula na hora: não confia na lista que a tela mostrou. */
        const alvo = classificados.filter(x => x.classe === classe && x.depois).slice(0, 2000);
        if (!alvo.length)
          return json(res, 200, { ok: true, aplicados: 0, resumo,
            mensagem: "Nenhum nome " + rotulo + " para arrumar agora." });
        /* Backup ANTES de mexer, empilhado sobre as limpezas anteriores. */
        const historico = lerHistorico();
        historico.push({ quando: new Date().toISOString(), tipo: classe, desfeito: false,
          itens: alvo.map(x => ({ id: x.id, arquivo: x.arquivo, antes: x.antes, depois: x.depois })) });
        gravarHistorico(historico);
        let aplicados = 0; const falhas = [];
        let indice = 0;
        await Promise.all(Array.from({ length: Math.min(6, alvo.length) }, async () => {
          while (indice < alvo.length) {
            const item = alvo[indice++];
            try {
              const conferido = await aplicarMetadados(item.id,
                { artist: item.depois.artista, title: item.depois.titulo });
              if (conferido && conferido.title && conferido.title !== item.depois.titulo)
                throw new Error("o servidor não confirmou o novo nome");
              aplicados++;
            } catch (e) { falhas.push({ arquivo: item.arquivo, erro: e.message }); }
          }
        }));
        logPainel("Limpar nomes: " + aplicados + " nome(s) " + rotulo + " aplicados (backup guardado).");
        return json(res, 200, { ok: aplicados > 0, aplicados, falhas: falhas.slice(0, 20), resumo,
          backup: backupAtual(),
          mensagem: aplicados + " nome(s) " + rotulo + " arrumados no formato Artista - Música. " +
            "Backup guardado: dá para desfazer aqui mesmo." +
            (falhas.length ? " " + falhas.length + " falharam." : "") +
            " Os " + resumo.conferir + " sem sugestão segura não foram mexidos." });
      }
      return json(res, 400, { erro: "Ação desconhecida." });
    }
    /* Renomear em massa: aplica o título (metadado) de cada faixa e
       devolve o resultado item a item. O nome do arquivo no servidor
       não muda por esta rota — a tela diz isso. */
    if (rota === "/painel/api/renomear-massa" && req.method === "POST") {
      const b = await lerJSON(req);
      const itens = (Array.isArray(b.itens) ? b.itens : []).slice(0, 200);
      if (!itens.length) return json(res, 400, { erro: "Nenhuma música marcada para renomear." });
      const resultados = [];
      for (const item of itens) {
        const id = Number(item && item.id);
        const titulo = textoLimpo(item && item.titulo, 200);
        if (!id || !titulo) { resultados.push({ id: id || null, ok: false, erro: "título vazio" }); continue; }
        try {
          const campos = { title: titulo };
          if (item.artista !== undefined) campos.artist = textoLimpo(item.artista, 200);
          const conferido = await aplicarMetadados(id, campos);
          const ok = !conferido || conferido.title === titulo;
          resultados.push({ id, ok, titulo, erro: ok ? null : "o servidor não confirmou o novo título" });
        } catch (e) { resultados.push({ id, ok: false, titulo, erro: e.message }); }
      }
      const okQtd = resultados.filter(r => r.ok).length;
      logPainel("Renomear em massa: " + okQtd + " de " + resultados.length + " título(s).");
      return json(res, 200, { ok: okQtd > 0, resultados,
        mensagem: okQtd + " de " + resultados.length + " título(s) atualizado(s) na biblioteca." });
    }
    /* Operações em massa da Gerenciar Músicas: excluir, adicionar à
       playlist e mover de pasta. Mover usa só operações reais já usadas
       no painel (baixar o arquivo, enviar para a pasta nova com os
       mesmos dados/playlists e apagar o antigo); se alguma etapa falhar,
       o item volta como erro/parcial, nunca como sucesso fingido. */
    if (rota === "/painel/api/arquivos-massa" && req.method === "POST") {
      const b = await lerJSON(req);
      const acao = textoLimpo(b.acao, 20);
      const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0))].slice(0, 100);
      /* Arquivos não processados (duração —) vêm sem id da biblioteca;
         eles são identificados pelo caminho e apagados/movidos pela
         operação em lote do servidor, que aceita caminhos. */
      const caminhos = [...new Set((Array.isArray(b.caminhos) ? b.caminhos : [])
        .map(c => String(c || "").replace(/^\/+/, "").trim())
        .filter(c => c && !c.includes("..")))].slice(0, 100);
      if (!ids.length && !caminhos.length) return json(res, 400, { erro: "Marque pelo menos uma música." });
      if (acao === "excluir" && b.confirmar !== true)
        return json(res, 400, { erro: "Confirme para apagar as músicas marcadas." });
      const playlistId = Number(b.playlistId) || 0;
      if (acao === "playlist" && !playlistId)
        return json(res, 400, { erro: "Escolha a playlist de destino." });
      const pastaDestino = pastaSegura(b.pastaDestino);
      const resultados = [];
      for (const id of ids) {
        try {
          if (acao === "excluir") {
            await azura("DELETE", S + "/file/" + id);
            resultados.push({ id, ok: true });
          } else if (acao === "playlist") {
            const atual = await azura("GET", S + "/file/" + id);
            const atuais = (atual.playlists || []).map(x => typeof x === "object" ? x.id : x);
            await azura("PUT", S + "/file/" + id,
              { playlists: [...new Set([...atuais, playlistId])] });
            resultados.push({ id, ok: true });
          } else if (acao === "mover") {
            const atual = await azura("GET", S + "/file/" + id);
            const caminhoAtual = String(atual.path || "");
            const base = path.basename(caminhoAtual);
            if (!base) throw new Error("o servidor não mostrou o caminho deste arquivo");
            const pastaAtual = caminhoAtual.includes("/")
              ? caminhoAtual.slice(0, caminhoAtual.lastIndexOf("/")) : "";
            if (pastaAtual === pastaDestino) {
              resultados.push({ id, ok: true, nota: "já estava nessa pasta" }); continue;
            }
            if (!AZURA_KEY) throw new Error("a chave de ligação com o servidor ainda não foi colocada");
            const r = await fetch(AZURA_URL + S + "/file/" + id + "/play",
              { headers: { "X-API-Key": AZURA_KEY }, signal: AbortSignal.timeout(60000) });
            if (!r.ok) throw new Error("o servidor não entregou o áudio para mover (erro " + r.status + ")");
            const buf = await lerRespostaLimitada(r, MAX_UPLOAD);
            const destino = pastaDestino ? pastaDestino + "/" + base : base;
            const enviado = await azura("POST", S + "/files",
              { path: destino, file: buf.toString("base64") });
            if (enviado && enviado.id) {
              const campos = {};
              for (const [de, para] of [["title","title"],["artist","artist"],["album","album"],
                  ["genre","genre"],["isrc","isrc"]])
                if (atual[de] !== undefined && atual[de] !== null) campos[para] = atual[de];
              const pls = (atual.playlists || []).map(x => typeof x === "object" ? x.id : x);
              if (pls.length) campos.playlists = pls;
              if (Object.keys(campos).length)
                await aplicarMetadados(enviado.id, campos).catch(() => {});
            }
            try {
              await azura("DELETE", S + "/file/" + id);
              resultados.push({ id, ok: true });
            } catch (e) {
              resultados.push({ id, ok: false,
                erro: "copiei para a pasta nova, mas não consegui apagar o antigo: " + e.message });
            }
          } else {
            return json(res, 400, { erro: "Ação desconhecida." });
          }
        } catch (e) { resultados.push({ id, ok: false, erro: e.message }); }
      }
      for (const caminho of caminhos) {
        try {
          const lote = acao === "excluir" ? { do: "delete", files: [caminho] }
            : acao === "mover" ? { do: "move", files: [caminho], directory: pastaDestino }
            : { do: "playlist", files: [caminho], playlists: [playlistId] };
          await azuraLoteArquivos(lote);
          resultados.push({ id: null, caminho, ok: true });
        } catch (e) { resultados.push({ id: null, caminho, ok: false, erro: e.message }); }
      }
      const okQtd = resultados.filter(r => r.ok).length;
      if (okQtd) invalidarCacheBiblioteca();
      const rotulo = acao === "excluir" ? "apagada(s)" : acao === "playlist"
        ? "colocada(s) na playlist" : "movida(s) de pasta";
      logPainel("Operação em massa (" + acao + "): " + okQtd + " de " + (ids.length + caminhos.length) + ".");
      return json(res, 200, { ok: okQtd > 0, resultados,
        mensagem: okQtd + " de " + (ids.length + caminhos.length) + " música(s) " + rotulo + "." +
          (okQtd < ids.length + caminhos.length ? " As que falharam estão marcadas na lista." : "") });
    }
    if (rota === "/painel/api/renomear-arquivo" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id);
      const novoNome = textoLimpo(b.novoNome, 160);
      if (!id || !novoNome) return json(res, 400, { erro: "Escolha o arquivo e o novo nome." });
      const resultado = await aplicarMetadados(id, { title: novoNome });
      invalidarCacheBiblioteca();
      logPainel("Arquivo renomeado para \"" + novoNome + "\".");
      return json(res, 200, { ok: true, arquivo: resultado,
        mensagem: "Tudo certo! Título atualizado para \"" + novoNome + "\" na biblioteca." });
    }

    /* ===== Vídeo meio: músicas, faixas, playlists, agendamentos ===== */
    if (rota === "/painel/api/biblioteca" && req.method === "GET") {
      const pasta = url.searchParams.get("pasta") || "";
      const busca = (url.searchParams.get("busca") || "").trim();
      const escopo = url.searchParams.get("escopo") || "";
      const [pastasR, quotaR, playlistsR] = await Promise.all([
        azura("GET", S + "/files/directories").catch(() => []),
        azura("GET", S + "/quota").catch(() => null),
        listarPlaylists().catch(() => [])
      ]);
      const pastasBrutas = Array.isArray(pastasR) ? pastasR :
        (pastasR.rows || pastasR.directories || pastasR.items || []);
      const pastas = pastasBrutas.map(x =>
        typeof x === "string" ? { caminho: x, nome: x.split("/").pop() } :
        { caminho: x.path || x.name, nome: (x.path || x.name || "").split("/").pop(), qtd: x.num_files ?? x.count ?? null })
        .filter(x => x.caminho);
      const mapearItem = i => {
        const m = i.media || i;
        return {
          id: m.id || i.id || null,
          caminho: i.path || m.path || i.name || "",
          nome: i.name || m.path || "",
          pasta: !!(i.is_dir || i.type === "directory"),
          titulo: m.title || null, artista: m.artist || null, album: m.album || null,
          genero: m.genre || null, isrc: m.isrc || null,
          capa: m.art || null, duracao: m.duration || m.length || null,
          playlists: (m.playlists || []).map(x => typeof x === "object" ? x.id : x)
        };
      };
      const listarPasta = async dir => {
        const q = dir ? "?currentDirectory=" + encodeURIComponent(dir) : "";
        const d = await azura("GET", S + "/files/list" + q);
        const brutos = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
        return brutos.map(mapearItem).filter(i => !i.pasta);
      };
      let itens = [], erroBusca = null;
      if (busca) {
        /* A busca do servidor só olha título/artista e exige a frase inteira.
           Para o Alex achar pelo nome do arquivo/pasta também, lemos as
           pastas (com cache curto) e filtramos aqui, sem acento e por
           palavras: "TOP 40 ... ZANELLA" acha os arquivos dessa pasta. */
        const normalizar = v => String(v || "").normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "").toLowerCase();
        const termos = normalizar(busca).split(/[^a-z0-9]+/).filter(t => t.length >= 2);
        let todos;
        if (escopo === "pasta") {
          todos = await listarPasta(pasta).catch(e => { erroBusca = e.message; return []; });
        } else if (Date.now() - cacheBuscaBiblioteca.quando < 60000 && cacheBuscaBiblioteca.itens.length) {
          todos = cacheBuscaBiblioteca.itens;
        } else {
          const dirs = ["", ...pastas.map(x => x.caminho)];
          todos = [];
          for (let i = 0; i < dirs.length; i += 3) {
            const lote = await Promise.all(dirs.slice(i, i + 3).map(dir =>
              listarPasta(dir).catch(e => { erroBusca = erroBusca || e.message; return []; })));
            for (const parte of lote) todos.push(...parte);
          }
          const vistos = new Set();
          todos = todos.filter(i => {
            const chave = i.id || i.caminho;
            if (vistos.has(chave)) return false;
            vistos.add(chave); return true;
          });
          if (todos.length) cacheBuscaBiblioteca = { quando: Date.now(), itens: todos };
        }
        itens = todos.filter(i => {
          const texto = normalizar([i.titulo, i.artista, i.album, i.nome, i.caminho].join(" "));
          return termos.length ? termos.every(t => texto.includes(t)) : texto.includes(normalizar(busca));
        });
      } else {
        const lista = await azura("GET", S + "/files/list" +
          (pasta ? "?currentDirectory=" + encodeURIComponent(pasta) : ""))
          .catch(e => ({ erro: e.message }));
        erroBusca = lista.erro || null;
        const brutos = Array.isArray(lista) ? lista : (lista.files || lista.items || lista.rows || []);
        itens = brutos.map(mapearItem);
      }
      const artistas = new Set(itens.map(i => i.artista).filter(Boolean));
      const arquivos = itens.filter(i => !i.pasta).map(i => ({
        ...i, titulo: i.titulo || String(i.nome || i.caminho || "").split("/").pop().replace(/\.[a-z0-9]+$/i, ""),
        audio: null
      }));
      const quota = quotaR ? {
        used: quotaR.used || null, available: quotaR.available || null,
        total: quotaR.total || null,
        used_bytes: quotaR.used_bytes ?? null, total_bytes: quotaR.total_bytes ?? null,
        num_files: quotaR.num_files ?? null
      } : null;
      return json(res, 200, { itens: arquivos, pastas: pastas.map(x => ({ ...x, itens: x.qtd ?? null })),
        quota, armazenamento: quotaR,
        totalItens: arquivos.length, totalBiblioteca: quotaR ? (quotaR.num_files ?? null) : null,
        artistas: artistas.size,
        playlists: playlistsR.map(x => ({ id: x.id, nome: x.name, faixas: x.num_songs || 0 })),
        totalPlaylists: playlistsR.length,
        faixasPlaylists: playlistsR.reduce((t, x) => t + (x.num_songs || 0), 0),
        artistasNestaLista: artistas.size,
        erro: erroBusca });
    }
    if (rota === "/painel/api/arquivo-metadados" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id || b.arquivoId);
      if (!id) return json(res, 400, { erro: "Escolha a faixa." });
      if (b.titulo !== undefined && !textoLimpo(b.titulo, 200))
        return json(res, 400, { erro: "O título da música não pode ficar vazio." });
      const atual = await azura("GET", S + "/file/" + id);
      const corpo = {};
      for (const campo of ["title", "artist", "album", "genre", "isrc", "lyrics", "playlists", "art"])
        if (atual && atual[campo] !== undefined) corpo[campo] = atual[campo];
      if (b.titulo !== undefined) corpo.title = textoLimpo(b.titulo, 200);
      if (b.artista !== undefined) corpo.artist = textoLimpo(b.artista, 200);
      if (b.album !== undefined) corpo.album = textoLimpo(b.album, 200);
      if (b.genero !== undefined) corpo.genre = textoLimpo(b.genero, 100);
      if (b.isrc !== undefined) corpo.isrc = textoLimpo(b.isrc, 30);
      const resultado = await azura("PUT", S + "/file/" + id, corpo);
      const conferido = await azura("GET", S + "/file/" + id).catch(() => resultado);
      invalidarCacheBiblioteca();
      logPainel("Metadados editados: \"" + (corpo.title || id) + "\".");
      return json(res, 200, { ok: true, arquivo: conferido,
        mensagem: "Tudo certo! Metadados salvos no servidor." +
          (b.ano ? " O ano (" + textoLimpo(b.ano, 4) + ") fica no arquivo original: este servidor não expôs esse campo para edição." : "") });
    }
    if (rota === "/painel/api/arquivo-apagar" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id || b.arquivoId);
      const caminho = String(b.caminho || "").replace(/^\/+/, "").trim();
      if ((!id && !caminho) || caminho.includes("..") || b.confirmar !== true) return json(res, 400, { erro: "Confirme para apagar o arquivo do servidor." });
      if (id) await azura("DELETE", S + "/file/" + id);
      else await azuraLoteArquivos({ do: "delete", files: [caminho] });
      invalidarCacheBiblioteca();
      logPainel("Arquivo apagado da biblioteca (id " + id + ").");
      return json(res, 200, { ok: true, mensagem: "Arquivo apagado do servidor." });
    }

    /* Ouvir/baixar uma música da biblioteca: proxy autenticado, a chave
       fica só no servidor e nunca vai para o navegador. */
    if (rota === "/painel/api/arquivo-audio" && req.method === "GET") {
      const id = Number(url.searchParams.get("id"));
      if (!id) return json(res, 400, { erro: "Escolha a música." });
      if (!AZURA_KEY) return json(res, 503, { erro: "A chave de ligação com o servidor ainda não foi colocada." });
      const cab = { "X-API-Key": AZURA_KEY };
      if (req.headers.range) cab.Range = req.headers.range;
      let r;
      try {
        r = await fetch(AZURA_URL + S + "/file/" + id + "/play",
          { headers: cab, signal: AbortSignal.timeout(60000) });
      } catch { return json(res, 502, { erro: "Não consegui falar com o servidor da rádio agora." }); }
      if (!r.ok && r.status !== 206)
        return json(res, 502, { erro: "O servidor não entregou o áudio desta música (erro " + r.status + ")." });
      const nome = String(url.searchParams.get("nome") || ("musica-" + id + ".mp3"))
        .replace(/[^\w.\- ]+/g, "_").slice(0, 120);
      res.writeHead(r.status, {
        "Content-Type": r.headers.get("content-type") || "audio/mpeg",
        ...(r.headers.get("content-length") ? { "Content-Length": r.headers.get("content-length") } : {}),
        ...(r.headers.get("content-range") ? { "Content-Range": r.headers.get("content-range") } : {}),
        "Accept-Ranges": "bytes",
        "Content-Disposition": (url.searchParams.get("baixar") ? "attachment" : "inline") +
          '; filename="' + nome + '"',
        "Cache-Control": "private, no-store"
      });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (rota === "/painel/api/agendamentos" && req.method === "GET") {
      const lista = await listarPlaylists();
      const agendamentos = [];
      for (const pl of lista) {
        for (const item of normalizarAgenda(pl.schedule_items)) {
          agendamentos.push({ playlistId: pl.id, playlist: pl.name, ligada: !!pl.is_enabled,
            inicio: item.start_time, fim: item.end_time,
            dias: item.days.length ? item.days : [0,1,2,3,4,5,6],
            faixas: pl.num_songs || 0 });
        }
      }
      return json(res, 200, { agendamentos,
        playlists: lista.map(p => ({ id: p.id, nome: p.name, faixas: p.num_songs || 0,
          duracao: p.total_length || 0, ligada: !!p.is_enabled, tipo: p.type || "default",
          agendamentos: (p.schedule_items || []).length })) });
    }
    if (rota === "/painel/api/novo-agendamento" && req.method === "POST") {
      const b = await lerJSON(req);
      const playlistId = Number(b.playlistId);
      const inicio = String(b.inicio || ""), fim = String(b.fim || "");
      const dias = (Array.isArray(b.dias) ? b.dias : []).map(Number).filter(d => d >= 0 && d <= 6);
      const hhmm = t => { const m = t.match(/^(\d{2}):(\d{2})$/); return m ? Number(m[1]) * 100 + Number(m[2]) : null; };
      if (!playlistId || hhmm(inicio) === null || hhmm(fim) === null || !dias.length)
        return json(res, 400, { erro: "Escolha a playlist, os dias e os horários de início e fim." });
      const atual = await azura("GET", S + "/playlist/" + playlistId);
      const itens = [...(atual.schedule_items || []),
        { start_time: hhmm(inicio), end_time: hhmm(fim), days: dias, loop_once: false }];
      await atualizarPlaylist(playlistId, { schedule_items: itens, is_enabled: true });
      logPainel("Novo agendamento: \"" + atual.name + "\" " + inicio + "–" + fim + ".");
      return json(res, 201, { ok: true,
        mensagem: "Tudo certo! \"" + atual.name + "\" agendada das " + inicio + " às " + fim + " nos dias escolhidos." });
    }
    if (rota === "/painel/api/restricoes-locutor" && req.method === "GET") {
      const dados = lerStreaming();
      return json(res, 200, { restricoes: dados.restricoes });
    }
    if (rota === "/painel/api/restricoes-locutor" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      if (b.apagar) {
        dados.restricoes = dados.restricoes.filter(r => r.id !== b.apagar);
        salvarStreaming(dados);
        return json(res, 200, { ok: true, restricoes: dados.restricoes, mensagem: "Restrição apagada." });
      }
      const restricao = { id: novoId(), locutor: textoLimpo(b.locutor, 60),
        dias: (Array.isArray(b.dias) ? b.dias : []).map(Number).filter(d => d >= 0 && d <= 6),
        inicio: textoLimpo(b.inicio, 5), fim: textoLimpo(b.fim, 5),
        criadoEm: new Date().toISOString() };
      if (!restricao.locutor || !restricao.dias.length || !/^\d{2}:\d{2}$/.test(restricao.inicio) || !/^\d{2}:\d{2}$/.test(restricao.fim))
        return json(res, 400, { erro: "Escolha o locutor, os dias e o horário permitido." });
      dados.restricoes.unshift(restricao);
      salvarStreaming(dados);
      return json(res, 201, { ok: true, restricao, restricoes: dados.restricoes,
        mensagem: "Restrição salva no painel como combinado com o locutor. Sendo honesto: o servidor ainda não barra a entrada fora desse horário sozinho." });
    }
    if (rota === "/painel/api/config-autodj" && req.method === "GET") {
      const dados = lerStreaming();
      let mount = null;
      try {
        const mounts = await azura("GET", S + "/mounts");
        if (Array.isArray(mounts)) mount = mounts.find(m => m.is_default) || mounts[0] || null;
      } catch {}
      return json(res, 200, { autodj: dados.autodj, mount,
        real: mount ? { formato: String(mount.autodj_format || mount.format || "mp3").toLowerCase(),
          bitrate: mount.autodj_bitrate || mount.bitrate || 128 } : null });
    }
    if (rota === "/painel/api/config-autodj" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      dados.autodj = Object.assign({}, dados.autodj, {
        canal: b.canal === "mono" ? "mono" : "estereo",
        formato: ["mp3", "aac"].includes(b.formato) ? b.formato : dados.autodj.formato,
        bitrate: [64, 96, 128, 192, 256, 320].includes(Number(b.bitrate)) ? Number(b.bitrate) : dados.autodj.bitrate,
        taxa: [44100, 48000].includes(Number(b.taxa)) ? Number(b.taxa) : dados.autodj.taxa,
        protecoes: b.protecoes !== false, aoVivo: b.aoVivo !== false
      });
      let aplicado = false, erro = null;
      try {
        const mounts = await azura("GET", S + "/mounts");
        const mount = Array.isArray(mounts) ? (mounts.find(m => m.is_default) || mounts[0]) : null;
        if (mount && mount.id) {
          await azura("PUT", S + "/mount/" + mount.id, Object.assign({}, mount, {
            autodj_format: dados.autodj.formato, autodj_bitrate: dados.autodj.bitrate
          }));
          aplicado = true;
        } else erro = "Não achei o ponto principal para aplicar formato/bitrate.";
      } catch (e) { erro = e.message; }
      salvarStreaming(dados);
      logPainel("Configurações do AutoDJ salvas (" + dados.autodj.formato.toUpperCase() + " " + dados.autodj.bitrate + " Kbps).");
      return json(res, 200, { ok: true, autodj: dados.autodj, aplicado,
        mensagem: aplicado
          ? "Tudo certo! Qualidade salva no servidor: " + dados.autodj.formato.toUpperCase() + " " + dados.autodj.bitrate + " Kbps. Reinicie o streaming para valer de vez."
          : "Salvo no painel, mas formato/bitrate ainda não aplicados no servidor: " + (erro || "tente de novo.") });
    }


    /* ===== Vídeo fim: ouvintes, estatísticas, chat, campanhas ===== */
    if (rota === "/painel/api/estatisticas" && req.method === "GET") {
      const dias = [1, 7, 30].includes(Number(url.searchParams.get("dias")))
        ? Number(url.searchParams.get("dias")) : 1;
      const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      const inicio = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" })
        .format(new Date(Date.now() - (dias - 1) * 86400000));
      const q = "?start=" + inicio + "&end=" + hoje;
      const tentar = p => p.then(d => ({ ok: true, d })).catch(e => ({ ok: false, erro: e.message }));
      const [historico, porStream, ouvintes] = await Promise.all([
        tentar(azura("GET", S + "/history" + q)),
        tentar(azura("GET", S + "/reports/overview/by-stream" + q)),
        ouvintesPorPais()
      ]);
      const hist = historico.ok && Array.isArray(historico.d) ? historico.d : [];
      const porHora = Array.from({ length: 24 }, () => ({ soma: 0, n: 0, pico: 0 }));
      const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
      const contagemMusicas = new Map();
      let insercoesComerciais = 0;
      for (const h of hist) {
        const quando = h.played_at ? new Date(h.played_at * 1000) : null;
        const ouv = Math.max(Number(h.listeners_start) || 0, Number(h.listeners_end) || 0);
        if (quando) {
          const partes = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo",
            weekday: "short", hour: "2-digit", hour12: false }).formatToParts(quando);
          const hora = Number(partes.find(x => x.type === "hour").value) % 24;
          const diaTxt = partes.find(x => x.type === "weekday").value;
          const dia = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[diaTxt] ?? 0;
          porHora[hora].soma += ouv; porHora[hora].n++; porHora[hora].pico = Math.max(porHora[hora].pico, ouv);
          heat[dia][hora] = Math.max(heat[dia][hora], ouv);
        }
        const titulo = h.song && h.song.title ? ((h.song.artist ? h.song.artist + " – " : "") + h.song.title) : null;
        if (titulo) contagemMusicas.set(titulo, (contagemMusicas.get(titulo) || 0) + 1);
        if (/comercia/i.test(String(h.playlist || ""))) insercoesComerciais++;
      }
      const linhas = porStream.ok && porStream.d && Array.isArray(porStream.d.all) ? porStream.d.all : [];
      const conexoes = linhas.length ? linhas.reduce((t, l) => t + (Number(l.listeners) || 0), 0) : null;
      const seg = linhas.reduce((t, l) => t + (Number(l.connected_seconds) || 0), 0);
      const site = lerSiteDB();
      const pedidosPeriodo = (site.pedidos || []).filter(p =>
        p.quando >= Date.now() - dias * 86400000).length;
      let grade = null;
      try {
        const lista = await listarPlaylists();
        grade = lista.filter(p => !RE_HORA_CERTA.test(String(p.name || "").trim()) &&
            !RE_VINHETAS.test(String(p.name || "").trim()))
          .map(p => ({ nome: p.name, faixas: p.num_songs || 0, ligada: !!p.is_enabled,
            horarios: (p.schedule_items || []).length }));
      } catch {}
      const campanhasResumo = (lerStreaming().campanhas || []).map(c => ({
        nome: c.nome, ativa: c.ativa !== false, frequencia: c.frequencia || null,
        inicio: c.inicio || "", fim: c.fim || "", metaInsercoes: c.metaInsercoes || 0 }));
      const historicoRecente = hist.slice(-20).reverse().map(h => ({
        musica: h.song && h.song.title
          ? ((h.song.artist ? h.song.artist + " – " : "") + h.song.title) : "—",
        playlist: String(h.playlist || ""),
        quando: h.played_at ? new Date(h.played_at * 1000).toISOString() : null,
        ouvintes: Math.max(Number(h.listeners_start) || 0, Number(h.listeners_end) || 0)
      }));
      return json(res, 200, {
        dias, conexoes,
        ouvintesUnicos: conexoes,
        pico: hist.length ? Math.max(...hist.map(h => Math.max(Number(h.listeners_start) || 0, Number(h.listeners_end) || 0))) : null,
        tempoMedioSeg: conexoes ? Math.round(seg / conexoes) : null,
        horasOuvidas: seg ? Math.round(seg / 360) / 10 : null,
        musicasTocadas: hist.length,
        insercoesComerciais,
        pedidos: pedidosPeriodo,
        porHora: porHora.map((h, hora) => ({ hora, media: h.n ? Math.round(h.soma / h.n * 10) / 10 : 0, pico: h.pico })),
        heatmap: heat,
        maisTocadas: [...contagemMusicas.entries()].map(([musica, vezes]) => ({ musica, vezes }))
          .sort((a, b) => b.vezes - a.vezes).slice(0, 20),
        paises: ouvintes.paises, ouvintesAgora: ouvintes.total,
        grade, campanhas: campanhasResumo, historicoRecente,
        avisos: [historico, porStream].filter(r => !r.ok).map(r => r.erro)
      });
    }
    if (rota === "/painel/api/chat" && req.method === "GET") {
      const dados = lerStreaming();
      return json(res, 200, { conversas: dados.chat });
    }
    if (rota === "/painel/api/chat/responder" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const conversa = dados.chat.find(c => c.id === b.conversaId);
      if (!conversa) return json(res, 404, { erro: "Conversa não encontrada." });
      const texto = textoLimpo(b.texto, 500);
      if (texto) conversa.mensagens.push({ de: "radio", texto, quando: new Date().toISOString() });
      conversa.estado = b.estado === "encerrada" ? "encerrada" : "aberta";
      salvarStreaming(dados);
      return json(res, 200, { ok: true, conversa,
        mensagem: texto ? "Resposta enviada para o ouvinte." : "Conversa atualizada." });
    }
    if (rota === "/painel/api/recados-aprovar" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      const id = String(b.id || "");
      if (dados.recadosAprovados.includes(id))
        dados.recadosAprovados = dados.recadosAprovados.filter(x => x !== id);
      else dados.recadosAprovados.push(id);
      salvarStreaming(dados);
      return json(res, 200, { ok: true, aprovados: dados.recadosAprovados,
        mensagem: dados.recadosAprovados.includes(id) ? "Recado aprovado." : "Aprovação retirada." });
    }
    if (rota === "/painel/api/recados-aprovados" && req.method === "GET") {
      const dados = lerStreaming();
      return json(res, 200, { aprovados: dados.recadosAprovados });
    }
    /* Campanhas: periodo/horarios/meta reais. A playlist Comerciais e
       uma so: a ultima campanha salva manda na frequencia e no
       agendamento (schedule_items com datas e horarios) dela. */
    function lerCamposCampanha(b, base) {
      const dataOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "";
      const horaOk = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || "")) ? String(v) : "";
      const c = Object.assign({}, base || {});
      if (b.nome !== undefined) c.nome = textoLimpo(b.nome, 80);
      if (b.frequencia !== undefined)
        c.frequencia = Math.min(100, Math.max(1, Number(b.frequencia) || 6));
      if (b.ativa !== undefined) c.ativa = b.ativa !== false;
      if (b.inicio !== undefined) c.inicio = dataOk(b.inicio);
      if (b.fim !== undefined) c.fim = dataOk(b.fim);
      if (b.horarioInicio !== undefined) c.horarioInicio = horaOk(b.horarioInicio);
      if (b.horarioFim !== undefined) c.horarioFim = horaOk(b.horarioFim);
      if (b.metaInsercoes !== undefined)
        c.metaInsercoes = Math.min(100000, Math.max(0, Math.floor(Number(b.metaInsercoes) || 0)));
      return c;
    }
    function erroCamposCampanha(c) {
      if (!c.nome) return "Dê um nome para a campanha.";
      if (c.inicio && c.fim && c.fim < c.inicio)
        return "A data final da campanha é antes da data inicial. Confira o período.";
      if ((c.horarioInicio && !c.horarioFim) || (!c.horarioInicio && c.horarioFim))
        return "Preencha os dois horários da campanha (começo e fim) ou deixe os dois vazios.";
      if (c.horarioInicio && c.horarioFim && c.horarioFim <= c.horarioInicio)
        return "O horário final da campanha precisa ser depois do horário inicial.";
      return null;
    }
    async function aplicarCampanha(campanha) {
      const lista = await listarPlaylists();
      let com = lista.find(x => /^comerciais$/i.test(String(x.name || "").trim()));
      if (!com) com = await azura("POST", S + "/playlists", { name: "Comerciais" });
      const num = h => Number(h.replace(":", ""));
      const agendamento = (campanha.inicio || campanha.fim || campanha.horarioInicio)
        ? [{ start_time: campanha.horarioInicio ? num(campanha.horarioInicio) : 0,
             end_time: campanha.horarioFim ? num(campanha.horarioFim) : 2359,
             start_date: campanha.inicio || null, end_date: campanha.fim || null,
             days: [], loop_once: false }]
        : [];
      await atualizarPlaylist(com.id, { type: "once_per_x_songs",
        play_per_songs: campanha.frequencia, is_enabled: campanha.ativa,
        schedule_items: agendamento });
      return com.id;
    }
    if (rota === "/painel/api/campanhas" && req.method === "GET") {
      const dados = lerStreaming();
      let comerciais = null;
      try {
        const lista = await listarPlaylists();
        comerciais = lista.find(p => /^comerciais$/i.test(String(p.name || "").trim())) || null;
      } catch {}
      return json(res, 200, { campanhas: dados.campanhas,
        blocos: dados.blocosComerciais, opcoesIntervalo: dados.opcoesIntervalo,
        comerciais: comerciais ? { id: comerciais.id, faixas: comerciais.num_songs || 0,
          frequencia: comerciais.play_per_songs || null, ligada: !!comerciais.is_enabled } : null });
    }
    if (rota === "/painel/api/campanhas" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      if (b.acao === "bloco") {
        const bloco = { id: novoId(), nome: textoLimpo(b.nome, 80) || "Bloco de comerciais",
          horario: textoLimpo(b.horario, 5),
          dias: (Array.isArray(b.dias) ? b.dias : []).map(Number).filter(d => d >= 0 && d <= 6) };
        if (!/^\d{2}:\d{2}$/.test(bloco.horario) || !bloco.dias.length)
          return json(res, 400, { erro: "Escolha o horário e os dias do bloco." });
        dados.blocosComerciais.unshift(bloco);
        salvarStreaming(dados);
        return json(res, 201, { ok: true, bloco, blocos: dados.blocosComerciais,
          mensagem: "Bloco salvo na grade de comerciais. Os comerciais tocam pela frequência da playlist Comerciais; o bloco organiza os horários combinados." });
      }
      if (b.acao === "opcoes") {
        dados.opcoesIntervalo = { vinhetaEntrada: b.vinhetaEntrada !== false,
          comerciais: b.comerciais !== false, vinhetaSaida: b.vinhetaSaida !== false };
        salvarStreaming(dados);
        return json(res, 200, { ok: true, opcoesIntervalo: dados.opcoesIntervalo,
          mensagem: "Opções do intervalo salvas." });
      }
      if (b.apagar) {
        dados.campanhas = dados.campanhas.filter(c => c.id !== b.apagar);
        dados.blocosComerciais = dados.blocosComerciais.filter(c => c.id !== b.apagar);
        salvarStreaming(dados);
        return json(res, 200, { ok: true, mensagem: "Apagado." });
      }
      if (b.acao === "editar") {
        const idx = dados.campanhas.findIndex(c => c.id === b.id);
        if (idx < 0) return json(res, 404, { erro: "Campanha não encontrada." });
        const editada = lerCamposCampanha(b, dados.campanhas[idx]);
        const erroC = erroCamposCampanha(editada);
        if (erroC) return json(res, 400, { erro: erroC });
        let aplicado = false, erro = null;
        try { await aplicarCampanha(editada); aplicado = true; }
        catch (e) { erro = e.message; }
        editada.aplicado = aplicado;
        editada.atualizadoEm = new Date().toISOString();
        dados.campanhas[idx] = editada;
        salvarStreaming(dados);
        logPainel("Campanha de comerciais \"" + editada.nome + "\" editada.");
        return json(res, 200, { ok: true, campanha: editada, campanhas: dados.campanhas,
          mensagem: aplicado
            ? "Tudo certo! Campanha \"" + editada.nome + "\" atualizada: um comercial a cada " +
              editada.frequencia + " músicas" + (editada.ativa ? "." : " (pausada).")
            : "Campanha salva no painel, mas ainda não foi aplicada no servidor: " + (erro || "tente de novo.") });
      }
      const campanha = lerCamposCampanha(b, { id: novoId(), frequencia: 6, ativa: true,
        inicio: "", fim: "", horarioInicio: "", horarioFim: "", metaInsercoes: 0,
        criadoEm: new Date().toISOString() });
      const erroC = erroCamposCampanha(campanha);
      if (erroC) return json(res, 400, { erro: erroC });
      let aplicado = false, erro = null;
      try { await aplicarCampanha(campanha); aplicado = true; }
      catch (e) { erro = e.message; }
      campanha.aplicado = aplicado;
      dados.campanhas.unshift(campanha);
      salvarStreaming(dados);
      logPainel("Campanha de comerciais \"" + campanha.nome + "\" salva.");
      return json(res, 201, { ok: true, campanha, campanhas: dados.campanhas,
        mensagem: aplicado
          ? "Tudo certo! Campanha salva: um comercial a cada " + campanha.frequencia + " músicas. Envie os áudios em Campanhas → Enviar comercial."
          : "Campanha salva no painel, mas a frequência ainda não foi aplicada no servidor: " + (erro || "tente de novo.") });
    }

    /* Relatorio de veiculacao: insercoes reais do historico do
       servidor. Comercial = tocou pela playlist Comerciais ou o arquivo
       esta na playlist/pasta de comerciais. Sem historico = vazio
       honesto, nunca insercao inventada. */
    if (rota === "/painel/api/relatorio-veiculacao" && req.method === "GET") {
      const dataOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "";
      const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      const fim = dataOk(url.searchParams.get("fim")) || hoje;
      const inicio = dataOk(url.searchParams.get("inicio")) ||
        new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" })
          .format(new Date(Date.now() - 29 * 86400000));
      if (fim < inicio) return json(res, 400, { erro: "A data final é antes da inicial. Confira o período." });
      const dados = lerStreaming();
      const campanha = dados.campanhas.find(c => c.id === url.searchParams.get("campanhaId")) || null;
      const iniEfetivo = campanha && campanha.inicio && campanha.inicio > inicio ? campanha.inicio : inicio;
      const fimEfetivo = campanha && campanha.fim && campanha.fim < fim ? campanha.fim : fim;
      const normalizar = v => String(v || "").normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      let insercoes = [], aviso = null;
      try {
        const historico = await azura("GET", S + "/history?start=" + iniEfetivo + "&end=" + fimEfetivo);
        const hist = Array.isArray(historico) ? historico : [];
        const titulosComerciais = new Set();
        try {
          const lista = await listarPlaylists();
          const com = lista.find(x => /^comerciais$/i.test(String(x.name || "").trim()));
          const fontes = [S + "/files/list", S + "/files/list?currentDirectory=comerciais"];
          for (const fonte of fontes) {
            try {
              const d = await azura("GET", fonte);
              const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
              for (const i of itens) {
                const m = i.media || i;
                const pls = (m.playlists || []).map(x => typeof x === "object" ? x.id : x);
                const caminho = String(i.path || m.path || "");
                if ((com && pls.includes(com.id)) || /^comerciais\//i.test(caminho)) {
                  if (m.title) titulosComerciais.add(normalizar(m.title));
                  const arq = caminho.split("/").pop().replace(/\.[a-z0-9]+$/i, "");
                  if (arq) titulosComerciais.add(normalizar(arq));
                }
              }
            } catch {}
          }
        } catch {}
        insercoes = hist.filter(h => {
          const titulo = h.song && h.song.title ? normalizar(h.song.title) : "";
          return /comercia/i.test(String(h.playlist || "")) ||
            (titulo && titulosComerciais.has(titulo));
        }).map(h => {
          const quando = h.played_at ? new Date(h.played_at * 1000) : null;
          return {
            quando: quando ? quando.toISOString() : null,
            dataHora: quando ? new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo",
              day: "2-digit", month: "2-digit", year: "numeric",
              hour: "2-digit", minute: "2-digit" }).format(quando) : "—",
            comercial: h.song && h.song.title
              ? ((h.song.artist ? h.song.artist + " – " : "") + h.song.title) : "Comercial",
            playlist: String(h.playlist || "Comerciais"),
            campanha: campanha ? campanha.nome : "",
            ouvintes: Math.max(Number(h.listeners_start) || 0, Number(h.listeners_end) || 0)
          };
        }).filter(i => i.quando)
          .sort((a, b) => b.quando.localeCompare(a.quando));
        if (!insercoes.length)
          aviso = "Nenhuma inserção de comercial neste período. O relatório enche conforme os comerciais tocam na rádio.";
      } catch (e) {
        aviso = "Não consegui ler o histórico do servidor agora. " +
          "Nenhuma inserção foi inventada: tente de novo em instantes.";
      }
      if (url.searchParams.get("formato") === "csv") {
        const celula = v => '"' + String(v === undefined || v === null ? "" : v).replace(/"/g, '""') + '"';
        const linhas = ["data_hora;comercial;playlist;campanha;ouvintes_no_momento"];
        for (const i of [...insercoes].reverse())
          linhas.push([i.dataHora, i.comercial, i.playlist, i.campanha, i.ouvintes].map(celula).join(";"));
        res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="relatorio-veiculacao-' + iniEfetivo + '-a-' + fimEfetivo + '.csv"',
          "Cache-Control": "no-store" });
        res.end("\ufeff" + linhas.join("\r\n") + "\r\n");
        return;
      }
      return json(res, 200, { inicio: iniEfetivo, fim: fimEfetivo,
        campanha: campanha ? { id: campanha.id, nome: campanha.nome,
          metaInsercoes: campanha.metaInsercoes || 0 } : null,
        total: insercoes.length, insercoes, aviso });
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

/* ---------- Site Home Page (editor do painel) ----------
   Os campos ficam em DATA_DIR/site-home.json. Slogan e aviso tambem
   refletem na homepage principal (o server.js le este arquivo e aplica
   nos dados do site). Tema/cores, logo, redes e blocos valem na pagina
   publica propria /painel/home, sem mexer nem encurtar a homepage
   atual. Dito assim, com honestidade, na tela do painel. */
const SITE_HOME_PADRAO = {
  ativa: true,
  titulo: "Radiooliveira2015",
  slogan: "A melhor web rádio do Brasil — sertanejo o dia todo",
  aviso: "AO VIVO — Radiooliveira2015, a melhor web rádio do Brasil!",
  descricao: "Ouça a Radiooliveira2015 ao vivo, peça sua música e fique por dentro da programação.",
  cor: "#5b2a86", cor2: "#f5b301", logoUrl: "",
  redes: { instagram: "", facebook: "", youtube: "", tiktok: "", kwai: "", whatsapp: "" },
  blocos: { player: true, grade: true, pedidos: true, chat: true },
  publicadoEm: null
};
function lerSiteHome() {
  try {
    const lido = JSON.parse(fs.readFileSync(SITE_HOME_FILE, "utf8"));
    const home = Object.assign({}, SITE_HOME_PADRAO, lido);
    home.redes = Object.assign({}, SITE_HOME_PADRAO.redes, lido.redes || {});
    home.blocos = Object.assign({}, SITE_HOME_PADRAO.blocos, lido.blocos || {});
    home.ativa = lido.ativa !== false;
    return home;
  } catch { return JSON.parse(JSON.stringify(SITE_HOME_PADRAO)); }
}
function salvarSiteHome(home) {
  const tmp = SITE_HOME_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(home, null, 2));
  fs.renameSync(tmp, SITE_HOME_FILE);
}
function paginaSiteHome(req, previa) {
  const home = lerSiteHome();
  const logo = home.logoUrl || "/logo.png";
  const cab = '<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + escHtml(home.titulo) + '</title>' +
    '<meta name="description" content="' + escHtml(home.descricao || home.slogan) + '">';
  const estilo = '<style>*{box-sizing:border-box;margin:0;padding:0}' +
    'body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:linear-gradient(180deg,' +
    escHtml(home.cor) + ',#12082e);color:#fff;min-height:100vh;padding:28px 16px 40px;text-align:center}' +
    '.aviso{background:' + escHtml(home.cor2) + ';color:#1a1206;font-weight:800;border-radius:999px;' +
    'padding:9px 16px;display:inline-block;max-width:94vw}' +
    '.logo{width:150px;height:150px;border-radius:50%;object-fit:cover;border:5px solid ' + escHtml(home.cor2) +
    ';margin:22px auto 6px;display:block;background:#fff}' +
    'h1{font-size:34px;margin:10px 0 6px}.slogan{color:#e8e2ff;font-size:17px}' +
    '.desc{color:#cfc4ee;max-width:520px;margin:12px auto 0;line-height:1.55}' +
    '.cartao{width:min(560px,96vw);margin:24px auto 0;background:#ffffff14;border:1px solid #ffffff2a;' +
    'border-radius:20px;padding:20px;text-align:left;line-height:1.6}' +
    '.cartao h2{font-size:19px;margin-bottom:10px}.cartao iframe{width:100%;border:0;border-radius:14px;background:#fff}' +
    '.play{width:96px;height:96px;border-radius:50%;border:none;cursor:pointer;background:' + escHtml(home.cor2) +
    ';color:#1a1206;font-size:40px;display:block;margin:8px auto}' +
    '.redes{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:26px}' +
    '.redes a{color:#fff;text-decoration:none;font-weight:700;border:1px solid #ffffff44;' +
    'border-radius:999px;padding:10px 16px}.rodape{margin-top:30px;color:#cfc4ee;font-size:13px}' +
    '.rodape a{color:inherit};text-decoration:none;font-weight:700;border:1px solid ${st.borda};background:${st.cartao};border-radius:999px;padding:11px 16px}.grade-linha{display:flex;justify-content:space-between;gap:12px;' +
    'padding:8px 0;border-bottom:1px solid #ffffff22}.grade-linha:last-child{border:none}</style>';
  if (!home.ativa && !previa) {
    return '<!DOCTYPE html><html lang="pt-BR"><head>' + cab + estilo + '</head><body>' +
      '<img class="logo" src="' + escHtml(logo) + '" alt="">' +
      '<h1>' + escHtml(home.titulo) + '</h1>' +
      '<p class="desc">Esta página está em pausa no momento. ' +
      'Ouça a rádio no site principal: <a href="/" style="color:#fff;font-weight:700">radiooliveira2015.com.br</a></p>' +
      '</body></html>';
  }
  const site = lerSiteDB();
  const grade = Array.isArray(site.grade) ? site.grade : [];
  const nomesRedes = { instagram: "Instagram", facebook: "Facebook", youtube: "YouTube",
    tiktok: "TikTok", kwai: "Kwai", whatsapp: "WhatsApp" };
  const redes = Object.keys(nomesRedes)
    .filter(k => home.redes[k])
    .map(k => '<a href="' + escHtml(home.redes[k]) + '" target="_blank" rel="noopener">' + nomesRedes[k] + '</a>')
    .join("");
  let corpo = (home.aviso ? '<span class="aviso">' + escHtml(home.aviso) + '</span>' : "") +
    '<img class="logo" src="' + escHtml(logo) + '" alt="' + escHtml(home.titulo) + '">' +
    '<h1>' + escHtml(home.titulo) + '</h1>' +
    '<p class="slogan">' + escHtml(home.slogan) + '</p>' +
    (home.descricao ? '<p class="desc">' + escHtml(home.descricao) + '</p>' : "");
  if (home.blocos.player) {
    corpo += '<div class="cartao" style="text-align:center"><h2>▶ Ouça ao vivo</h2>' +
      '<button class="play" id="btnPlay" aria-label="Ouvir a rádio">▶</button>' +
      '<p id="agoraTxt">Toque no play para ouvir</p></div>' +
      '<audio id="audio" preload="none"></audio><script>' +
      'var a=document.getElementById("audio"),b=document.getElementById("btnPlay");' +
      'b.onclick=function(){if(a.paused){if(!a.src)a.src=' + JSON.stringify("/radio.mp3") +
      ';a.play().then(function(){b.textContent="⏸";}).catch(function(){alert("Não consegui tocar agora.");});}' +
      'else{a.pause();a.removeAttribute("src");a.load();b.textContent="▶";}};' +
      'function ag(){fetch("/api/agora").then(function(r){return r.json();}).then(function(d){' +
      'if(d&&d.musica)document.getElementById("agoraTxt").textContent=d.musica;' +
      '}).catch(function(){});}ag();setInterval(ag,30000);</' + 'script>';
  }
  if (home.blocos.grade && grade.length) {
    corpo += '<div class="cartao"><h2>🗓 Grade de programação</h2>' +
      grade.map(g => '<div class="grade-linha"><span><b>' + escHtml(g.inicio || "") + '</b> ' +
        escHtml(g.estilo || "") + '</span><span>' + escHtml(g.nome || "") + '</span></div>').join("") +
      '<p style="color:#cfc4ee;margin-top:8px">Horário de Brasília.</p></div>';
  }
  if (home.blocos.pedidos)
    corpo += '<div class="cartao"><h2>🎵 Pedidos de música</h2>' +
      '<iframe src="/app/widget/pedidos" style="height:280px" title="Pedidos de música"></iframe></div>';
  if (home.blocos.chat)
    corpo += '<div class="cartao"><h2>💬 Chat com a rádio</h2>' +
      '<iframe src="/app/widget/chat" style="height:380px" title="Chat com a rádio"></iframe></div>';
  if (redes) corpo += '<div class="redes">' + redes + '</div>';
  corpo += '<p class="rodape">© 2026 ' + escHtml(home.titulo) +
    ' · <a href="/">radiooliveira2015.com.br</a> · <a href="/app">Página do app</a></p>';
  return '<!DOCTYPE html><html lang="pt-BR"><head>' + cab + estilo + '</head><body>' + corpo + '</body></html>';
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
  const anuncio = app.anuncio && app.anuncio.ligado && app.anuncio.texto
    ? (app.anuncio.link
      ? '<a class="anuncio" href="' + escHtml(app.anuncio.link) + '" target="_blank" rel="noopener">📣 ' + escHtml(app.anuncio.texto) + '</a>'
      : '<p class="anuncio">📣 ' + escHtml(app.anuncio.texto) + '</p>')
    : "";
  const menusApp = (app.menus || []).filter(m => m.mostrar !== false)
    .map(m => '<a href="' + escHtml(m.link) + '">' + escHtml(m.nome) + '</a>').join("");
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
.anuncio{display:block;width:min(460px,94vw);margin:20px auto 0;padding:15px 18px;border-radius:16px;background:${escHtml(app.cor2)};color:#1a1206;font-weight:800;text-decoration:none;line-height:1.45}
.menus{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;width:min(520px,96vw);margin:24px auto 0}
.menus a{color:${st.texto};text-decoration:none;font-weight:700;border:1px solid ${st.borda};background:${st.cartao};border-radius:999px;padding:11px 16px}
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
<div style="display:flex;gap:10px;justify-content:center;margin-top:18px;flex-wrap:wrap">
<button class="reacao" onclick="reagir('curtida')">👍 Curti</button>
<button class="reacao" onclick="reagir('naoCurtida')">👎 Não curti</button>
<button class="reacao" onclick="compartilhar()">↗ Compartilhar</button>
</div>
<style>.reacao{padding:12px 18px;border-radius:999px;border:1px solid ${st.borda};background:${st.cartao};color:${st.texto};font-weight:700;cursor:pointer}</style>
<a class="btn" href="/Radiooliveira2015.apk">📲 ${escHtml(app.textoBotao)} (Android)</a>
${zap}
${anuncio}
${menusApp ? '<nav class="menus">' + menusApp + '</nav>' : ""}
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
    if(!audio.src)audio.src=${JSON.stringify("/radio.mp3")};
    audio.play().then(function(){btn.textContent="⏸";}).catch(function(){alert("Não consegui tocar agora. Confira a internet e tente de novo.");});
  }else{audio.pause();audio.removeAttribute("src");audio.load();btn.textContent="▶";}
};
function agora(){
  fetch("/api/agora",{cache:"no-store"}).then(function(r){return r.json();}).then(function(d){
    if(d&&d.titulo){
      document.getElementById("agoraTitulo").textContent=d.titulo;
      document.getElementById("agoraArtista").textContent=d.artista||"";
    }
  }).catch(function(){});
}
agora();setInterval(agora,30000);
function musicaAtual(){var t=document.getElementById("agoraTitulo").textContent;
  var a=document.getElementById("agoraArtista").textContent;
  return (a&&a.indexOf("ao vivo")<0?a+" – ":"")+t;}
function reagir(tipo){
  fetch("/painel/api/reacao",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({tipo:tipo,musica:musicaAtual()})})
  .then(function(){alert(tipo==="curtida"?"Obrigado! Sua curtida foi registrada.":"Registrado. Obrigado por avisar!");})
  .catch(function(){});
}
function compartilhar(){
  fetch("/painel/api/reacao",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({tipo:"compartilhamento",musica:musicaAtual()})}).catch(function(){});
  if(navigator.share){navigator.share({title:document.title,url:location.href}).catch(function(){});}
  else if(navigator.clipboard){navigator.clipboard.writeText(location.href);alert("Link copiado para compartilhar!");}
}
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
    if (p.startsWith("/app/widget/") && p !== "/app/widget/tocando" && p !== "/app/widget/ouvintes") {
      const app = lerApp();
      const cor = /^#[0-9a-fA-F]{6}$/.test(url.searchParams.get("cor") || "")
        ? url.searchParams.get("cor") : app.cor;
      const tipo = p.replace("/app/widget/", "");
      const base = '<style>body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#fff;color:#141a2e}' +
        '.cab{background:' + cor + ';color:#fff;padding:14px 16px;font-weight:800}.corpo{padding:14px 16px}' +
        'input,textarea{width:100%;box-sizing:border-box;padding:12px;border:1px solid #dfe3ee;border-radius:11px;margin:6px 0;font-size:15px}' +
        'button{width:100%;padding:13px;border:none;border-radius:12px;background:' + cor + ';color:#fff;font-weight:800;cursor:pointer}' +
        '.item{padding:10px 0;border-bottom:1px solid #e3e7ef}.mut{color:#6b7385}</style>';
      let titulo = "Radiooliveira2015", corpo = "";
      if (tipo === "pedidos") {
        titulo = "🎵 Pedidos de Música";
        corpo = '<input id="n" placeholder="Seu nome" maxlength="60"><input id="t" placeholder="Música e artista que você quer ouvir" maxlength="160">' +
          '<button onclick="enviar()">Pedir música</button><p class="mut" id="m"></p>' +
          '<script>function enviar(){fetch("/api/pedido",{method:"POST",headers:{"Content-Type":"application/json"},' +
          'body:JSON.stringify({nome:document.getElementById("n").value,pedido:document.getElementById("t").value})})' +
          '.then(function(r){document.getElementById("m").textContent=r.ok?"Pedido enviado! Obrigado.":"Confira nome e música e tente de novo.";})' +
          '.catch(function(){document.getElementById("m").textContent="Sem conexão agora.";});}</' + 'script>';
      } else if (tipo === "recados") {
        titulo = "📌 Mural de Recados";
        corpo = '<div id="lista"><p class="mut">Carregando recados…</p></div>' +
          '<input id="n" placeholder="Seu nome" maxlength="60"><textarea id="t" placeholder="Seu recado" maxlength="300"></textarea>' +
          '<button onclick="enviar()">Deixar recado</button><p class="mut" id="m"></p>' +
          '<script>function esc(t){return String(t||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");}' +
          'function ler(){fetch("/api/site").then(function(r){return r.json();}).then(function(d){' +
          'document.getElementById("lista").innerHTML=(d.recados||[]).slice(0,8).map(function(r){' +
          'return "<div class=item><b>"+esc(r.nome)+"</b>: "+esc(r.texto)+"</div>";}).join("")||"<p class=mut>Nenhum recado ainda.</p>";' +
          '}).catch(function(){});}ler();' +
          'function enviar(){fetch("/api/recado",{method:"POST",headers:{"Content-Type":"application/json"},' +
          'body:JSON.stringify({nome:document.getElementById("n").value,texto:document.getElementById("t").value})})' +
          '.then(function(r){document.getElementById("m").textContent=r.ok?"Recado enviado!":"Confira e tente de novo.";ler();})' +
          '.catch(function(){});}</' + 'script>';
      } else if (tipo === "top") {
        titulo = "🏆 Top Músicas";
        corpo = '<div id="lista"><p class="mut">Carregando…</p></div>' +
          '<script>function esc(t){return String(t||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");}' +
          'fetch("/api/site").then(function(r){return r.json();}).then(function(d){' +
          'document.getElementById("lista").innerHTML=(d.top10||[]).map(function(m,i){' +
          'return "<div class=item><b>"+(i+1)+".</b> "+esc(m.titulo||m.nome||"")+" <span class=mut>"+esc(m.artista||"")+"</span></div>";}).join("");' +
          '}).catch(function(){});</' + 'script>';
      } else if (tipo === "grade") {
        titulo = "🗓 Grade de Programação";
        corpo = '<div class="item"><b>Seg–Sex 00:00–20:00</b> SERTANEJOS 2024-2025</div>' +
          '<div class="item"><b>Sáb/Dom 00:00–16:00</b> SERTANEJOS 2024-2025</div>' +
          '<div class="item"><b>Sáb/Dom 16:00–18:00</b> Musicas De Pagode</div>' +
          '<div class="item"><b>Sáb/Dom 18:00–20:00</b> SERTANEJOS 2024-2025</div>' +
          '<div class="item"><b>20:00–22:00</b> Dance</div><div class="item"><b>22:00–00:00</b> Internacional</div>' +
          '<p class="mut">Horário de Brasília. A grade troca sozinha.</p>';
      } else if (tipo === "historico") {
        titulo = "🎧 Últimas músicas";
        corpo = '<div id="lista"><p class="mut">Carregando…</p></div>' +
          '<script>function esc(t){return String(t||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");}' +
          'fetch("/painel/api/agora").then(function(r){return r.json();}).then(function(d){' +
          'var h=(d.song_history||[]).filter(function(x){var t=((x.song&&x.song.artist)||"")+((x.song&&x.song.title)||"");return !/[ÿþ]/.test(t)&&!/vinheta|hora[-_ ]?\d/i.test(t)&&!/vinheta|hora/i.test(x.playlist||"");}).slice(0,8);' +
          'document.getElementById("lista").innerHTML=h.map(function(x){' +
          'return "<div class=item>"+esc((x.song.artist?x.song.artist+" – ":"")+x.song.title)+"</div>";}).join("")||"<p class=mut>Sem histórico ainda.</p>";' +
          '}).catch(function(){});</' + 'script>';
      } else if (tipo === "chat") {
        titulo = "💬 Chat ao Vivo";
        corpo = '<div id="msgs" style="max-height:260px;overflow-y:auto;margin-bottom:10px"><p class="mut">Converse com a rádio aqui mesmo.</p></div>' +
          '<input id="n" placeholder="Seu nome" maxlength="60"><textarea id="t" placeholder="Sua mensagem" maxlength="500"></textarea>' +
          '<button onclick="enviar()">Enviar mensagem</button><p class="mut" id="m"></p>' +
          '<script>var cid=localStorage.getItem("ro2015-chat")||"";' +
          'function esc(t){return String(t||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");}' +
          'function pintar(msgs){document.getElementById("msgs").innerHTML=msgs.map(function(x){' +
          'return "<div class=item><b>"+(x.de==="radio"?"Radiooliveira2015":"Você")+":</b> "+esc(x.texto)+"</div>";}).join("");' +
          'var c=document.getElementById("msgs");c.scrollTop=c.scrollHeight;}' +
          'function ler(){if(!cid)return;fetch("/painel/api/chat/ler?conversaId="+encodeURIComponent(cid))' +
          '.then(function(r){return r.json();}).then(function(d){if(d.conversa)pintar(d.conversa.mensagens);}).catch(function(){});}' +
          'function enviar(){fetch("/painel/api/chat/enviar",{method:"POST",headers:{"Content-Type":"application/json"},' +
          'body:JSON.stringify({conversaId:cid,nome:document.getElementById("n").value,texto:document.getElementById("t").value})})' +
          '.then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})' +
          '.then(function(x){document.getElementById("m").textContent=x.d.mensagem||x.d.erro||"";' +
          'if(x.ok){cid=x.d.conversaId;localStorage.setItem("ro2015-chat",cid);document.getElementById("t").value="";ler();}})' +
          '.catch(function(){});}ler();setInterval(ler,8000);</' + 'script>';
      } else return false;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escHtml(titulo) + '</title>' + base +
        '</head><body><div class="cab">' + escHtml(titulo) + '</div><div class="corpo">' + corpo + '</div></body></html>');
      return true;
    }
    if (p === "/app/player" || p === "/app/widget/tocando" || p === "/app/widget/ouvintes") {
      const app = lerApp();
      const modelo = ["classico","barra","cartao","mini","grande","escuro","claro","ouro","compacto","fixa"].includes(url.searchParams.get("modelo"))
        ? url.searchParams.get("modelo") : "classico";
      const fixa = modelo === "fixa";
      const corParam = /^#[0-9a-fA-F]{6}$/.test(url.searchParams.get("cor") || "")
        ? url.searchParams.get("cor") : null;
      const fundo = corParam || (modelo === "claro" ? "#ffffff" : modelo === "escuro" ? "#0a0a0a" : modelo === "ouro" ? "#1a1206" : app.cor);
      const texto = modelo === "claro" ? "#141a2e" : "#ffffff";
      /* Nos modelos de player vai sempre a logo nova RO2015 transparente.
         Nao usar app.logoUrl aqui: ela pode apontar para a foto antiga
         redonda salva no painel, que o Alex pediu para tirar dos players. */
      const logo = "/ro2015-logo.png";
      const logoLargura = fixa ? 132 : modelo === "grande" ? 190
        : modelo === "cartao" ? 160
        : ["barra", "mini", "compacto"].includes(modelo) ? 104 : 132;
      const logoMaxLargura = fixa ? "30vw" : modelo === "grande" ? "58vw"
        : modelo === "cartao" ? "52vw"
        : ["barra", "mini", "compacto"].includes(modelo) ? "34vw" : "42vw";
      const logoAltura = fixa ? 48 : modelo === "grande" ? 72 : 56;
      let corpo = "";
      if (p === "/app/player") {
        corpo = '<img src="' + logo + '" alt="RO2015 Streaming" style="width:' + logoLargura +
          'px;max-width:' + logoMaxLargura + ';height:auto;max-height:' + logoAltura +
          'px;object-fit:contain;flex:0 1 auto;min-width:0;background:transparent;' +
          'filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))">' +
          '<div style="flex:1;min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escHtml(app.nome) + '</b>' +
          '<span id="t" style="display:block;opacity:.85;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Toque no play para ouvir</span></div>' +
          '<button id="b" aria-label="Ouvir" style="width:' + (fixa ? 52 : 64) + 'px;height:' + (fixa ? 52 : 64) + 'px;flex:none;border-radius:50%;border:none;background:' + escHtml(app.cor2) + ';color:#1a1206;font-size:26px;cursor:pointer">▶</button>' +
          (url.searchParams.get("redes") === "1"
            ? '<div class="redes" style="display:flex;gap:10px;font-size:13px;font-weight:700;flex:none">' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://instagram.com/radiooliveira2015">Instagram</a>' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://x.com/Radiooliveira15">X</a>' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://facebook.com/100022133559026">Facebook</a>' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://wa.me/5527997086521">WhatsApp</a></div>'
            : "") +
          '<audio id="a" preload="none"></audio><script>' +
          'var a=document.getElementById("a"),b=document.getElementById("b");' +
          'b.onclick=function(){if(a.paused){if(!a.src)a.src=' + JSON.stringify("/radio.mp3") + ';a.play().then(function(){b.textContent="⏸";});}else{a.pause();a.removeAttribute("src");a.load();b.textContent="▶";}};' +
          'function ag(){fetch("/api/agora").then(function(r){return r.json();}).then(function(d){if(d&&d.musica)document.getElementById("t").textContent=d.musica;}).catch(function(){});}ag();setInterval(ag,30000);' +
          '</' + 'script>';
      } else if (p === "/app/widget/tocando") {
        corpo = '<span style="font-size:22px">🎵</span><div style="flex:1;min-width:0">' +
          '<b style="display:block;font-size:13px;letter-spacing:.5px;opacity:.8">TOCANDO AGORA</b>' +
          '<span id="t" style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Carregando…</span></div>' +
          '<script>function ag(){fetch("/api/agora").then(function(r){return r.json();}).then(function(d){document.getElementById("t").textContent=(d&&d.musica)||"Radiooliveira2015 ao vivo";}).catch(function(){});}ag();setInterval(ag,30000);</' + 'script>';
      } else {
        corpo = '<span style="font-size:22px">👥</span><div style="flex:1;min-width:0">' +
          '<b id="n" style="font-size:26px">—</b> <span style="opacity:.85">ouvintes agora</span></div>' +
          '<script>function ag(){fetch("/painel/api/agora").then(function(r){return r.json();}).then(function(d){document.getElementById("n").textContent=(d.listeners&&d.listeners.current)||0;}).catch(function(){});}ag();setInterval(ag,30000);</' + 'script>';
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escHtml(app.nome) + '</title>' +
        (fixa ? '<style>@media (max-width:640px){.redes{display:none !important}}</style>' : '') + '</head>' +
        '<body style="margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:' + fundo + ';color:' + texto + '">' +
        '<div style="display:flex;align-items:center;gap:14px;box-sizing:border-box;' +
        (fixa ? 'padding:10px 14px;height:72px;width:100%;flex-wrap:nowrap;justify-content:flex-start;text-align:left'
              : 'padding:14px 16px;min-height:64px;flex-wrap:wrap;justify-content:'+(modelo==='cartao'||modelo==='grande'?'center':'flex-start')+';text-align:'+(modelo==='cartao'||modelo==='grande'?'center':'left')) +
        '">' + corpo + '</div></body></html>');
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
  "/painel/logo.png": ["logo.png", "image/png"],
  "/painel/vozes/voz1-hora.mp3": ["vozes/voz1-hora.mp3", "audio/mpeg"],
  "/painel/vozes/voz2-hora.mp3": ["vozes/voz2-hora.mp3", "audio/mpeg"],
  "/painel/vozes/voz3-hora.mp3": ["vozes/voz3-hora.mp3", "audio/mpeg"],
  "/painel/vozes/voz-homem1-hora.mp3": ["vozes/voz-homem1-hora.mp3", "audio/mpeg"],
  "/painel/vozes/voz-homem2-hora.mp3": ["vozes/voz-homem2-hora.mp3", "audio/mpeg"],
  "/painel/vozes/voz-homem3-hora.mp3": ["vozes/voz-homem3-hora.mp3", "audio/mpeg"]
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
  if (p === "/painel/home" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache",
      "X-Robots-Tag": "noindex, nofollow" });
    res.end(paginaSiteHome(req, url.searchParams.get("previa") === "1"));
    return true;
  }
  if (p === "/painel/convidados" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow" });
    res.end(paginaConvidado(url));
    return true;
  }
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

/* Agendamentos de disparo: a cada minuto, coloca na fila o que venceu.
   Texto agendado gera a voz e enfileira na hora marcada; YouTube não
   executa sozinho e fica marcado com o motivo, sem fingir que tocou. */
setInterval(async () => {
  try {
    const dados = lerStreaming();
    const vencidos = dados.disparos.filter(d => d.estado === "agendado" && d.quando &&
      new Date(d.quando).getTime() <= Date.now());
    if (!vencidos.length) return;
    for (const item of vencidos) {
      try {
        if ((item.tipo === "musica" || item.tipo === "audio") && item.arquivoId) {
          await enfileirarMedia({ id: item.arquivoId });
          item.estado = "feito"; item.resultado = "Colocado na fila no horário agendado.";
        } else if (item.tipo === "hora-certa") {
          const hora = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false })
            .format(new Date()).padStart(2, "0");
          const d = await azura("GET", S + "/files/list?currentDirectory=" + encodeURIComponent("hora-certa"));
          const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
          const arq = itens.find(i => String(i.name || i.path || "").toLowerCase().endsWith("hora-" + hora + ".mp3"));
          if (!arq || !arq.id) throw new Error("Arquivo da hora certa não encontrado.");
          await enfileirarMedia({ id: arq.id, unique_id: arq.unique_id || (arq.media && arq.media.unique_id) });
          item.estado = "feito"; item.resultado = "Hora certa colocada na fila no horário agendado.";
        } else if (item.tipo === "texto") {
          if (!item.texto) throw new Error("Mensagem agendada sem texto.");
          const gerado = await dispararTextoFalado(item.texto);
          item.arquivoId = gerado.arquivoId;
          item.estado = "feito";
          item.resultado = "Mensagem gerada na voz de locutor e colocada na fila no horário agendado.";
        } else {
          item.estado = "erro";
          item.resultado = "Este tipo não toca sozinho no servidor (YouTube). Envie o áudio para agendar.";
        }
      } catch (e) { item.estado = "erro"; item.resultado = e.message; }
    }
    salvarStreaming(dados);
  } catch {}
}, 60000).unref();

/* Console público do convidado: testa microfone e ouve a rádio.
   Falar no ar continua pelo locutor/programa — dito na própria tela. */
function paginaConvidado(url) {
  const codigo = escHtml(url.searchParams.get("codigo") || "");
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sala de convidados — Radiooliveira2015</title>
<style>body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#0a1030;color:#fff;margin:0;padding:28px 18px;text-align:center}
.card{max-width:520px;margin:0 auto;background:#141b3d;border:1px solid #ffffff2a;border-radius:22px;padding:26px}
input{width:100%;box-sizing:border-box;padding:15px;border-radius:13px;border:1px solid #ffffff33;background:#0a1030;color:#fff;font-size:16px;margin:10px 0}
button{width:100%;padding:16px;border:none;border-radius:14px;background:#00b33c;color:#fff;font-size:17px;font-weight:800;cursor:pointer;margin-top:10px}
button.sec{background:#232c5c}.mut{color:#aab3d6;line-height:1.55}.medidor{height:14px;background:#ffffff1f;border-radius:8px;overflow:hidden;margin:14px 0}
.medidor i{display:block;height:100%;width:0;background:#00e676;transition:width .08s}</style></head><body>
<div class="card"><h1>🎙 Sala de convidados</h1>
<p class="mut">Você foi convidado para participar da <b>Radiooliveira2015</b>. Entre com seu nome, teste o microfone e ouça a rádio aqui.</p>
<input id="nome" placeholder="Seu nome" maxlength="60">
<button onclick="entrar()">Entrar na sala</button>
<p id="msg" class="mut"></p>
<div id="console" style="display:none">
<div class="medidor"><i id="nivel"></i></div>
<p class="mut" id="micTxt">Microfone desligado.</p>
<button class="sec" onclick="testarMic()">🎤 Testar meu microfone</button>
<button onclick="ouvir()" id="btnOuvir">▶ Ouvir a rádio</button>
<p class="mut">Sendo direto: sua voz ainda não entra no ar por esta página. O Alex te chama pelo telefone/WhatsApp ou te passa um usuário de locutor para entrar pelo programa. Esta sala serve para você se preparar e acompanhar a rádio.</p>
</div></div>
<audio id="audio" preload="none"></audio>
<script>
var codigo=${JSON.stringify(codigo)};
function entrar(){
  fetch("/painel/api/sala-convidados/entrar",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({codigo:codigo,nome:document.getElementById("nome").value})})
  .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})
  .then(function(x){
    document.getElementById("msg").textContent=x.d.mensagem||x.d.erro||"";
    if(x.ok)document.getElementById("console").style.display="block";
  }).catch(function(){document.getElementById("msg").textContent="Sem conexão agora. Tente de novo.";});
}
function testarMic(){
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){
    document.getElementById("micTxt").textContent="Este aparelho não liberou o microfone aqui.";return;}
  navigator.mediaDevices.getUserMedia({audio:true}).then(function(stream){
    document.getElementById("micTxt").textContent="Microfone ligado: fale e veja a barrinha mexer.";
    var ctx=new (window.AudioContext||window.webkitAudioContext)();
    var fonte=ctx.createMediaStreamSource(stream), an=ctx.createAnalyser();
    an.fftSize=512; fonte.connect(an);
    var dados=new Uint8Array(an.frequencyBinCount);
    (function loop(){an.getByteFrequencyData(dados);
      var soma=0;for(var i=0;i<dados.length;i++)soma+=dados[i];
      document.getElementById("nivel").style.width=Math.min(100,soma/dados.length*1.6)+"%";
      requestAnimationFrame(loop);})();
  }).catch(function(){document.getElementById("micTxt").textContent="Permita o microfone no navegador para testar.";});
}
function ouvir(){
  var a=document.getElementById("audio"),b=document.getElementById("btnOuvir");
  if(a.paused){if(!a.src)a.src=${JSON.stringify("/radio.mp3")};
    a.play().then(function(){b.textContent="⏸ Pausar a rádio";});}
  else{a.pause();a.removeAttribute("src");a.load();b.textContent="▶ Ouvir a rádio";}
}
</script></body></html>`;
}

module.exports = { tratar, tratarApp, sessaoValida, limpezaAutomaticaVozesAntigas, embaralharPlaylistsMusica, ehPlaylistMusica, garantirTransicaoSemMontar, classificarLimpezaNome, previaLimpezaNomes, pedirMusicaAutomatico, chavesMusicaPedido, registroBloqueioMusica, limitePessoaPedido, escolherMusicaPedido, pontuarPedido, normalizarPedido, textoAnuncioPedido, nomeOuvinteAnuncio, limparNomeFalado, montarSsmlFalado, gerarAudioTexto, acrescentarSilencioMp3, analisarPedido, encontrarMusicaExterna, importarMusicaExterna, licencaExternaPermitida, buscarMusicasLicenciadas, importarAudioUrl, nomeArquivoMusica, licencaBuscaPermitida, normalizarCaminhoPastaNova, criarPastaBiblioteca, apagarPastaVaziaBiblioteca, carregarBibliotecaPedidos, invalidarCacheBiblioteca, ehCopiaDaMusicaPedida, limparFilaParaPedido, vigiaFilaPedidos,
  itemCasaChavesBloqueio, removerAnuncioDaFila, musicaTocandoOuSeguinte,
  garantirPlaylistPedidosOuvinte, garantirPlaylistDisparos,
  garantirPlaylistHoraMinutos };
