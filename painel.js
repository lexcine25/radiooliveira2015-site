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
const STREAMING_FILE = path.join(DATA_DIR, "streaming.json");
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


/* ---------- Geo-Blocking e Proteção ----------
   A regra que o Alex escolhe fica em DATA_DIR/streaming.json. A aplicação
   real é no perfil da estação do AzuraCast: frontend_config.banned_countries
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
  preferencias: { telaInicial: "inicio", mostrarAtalho: true, idioma: "pt-BR", fuso: "America/Sao_Paulo" },
  player: { modelo: "classico", cor: "#5b2a86", popup: false, responsivo: true, autoplay: false, redes: true },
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
  recadosAprovados: []
};
function lerStreaming() {
  try {
    const lido = JSON.parse(fs.readFileSync(STREAMING_FILE, "utf8"));
    const base = JSON.parse(JSON.stringify(STREAMING_PADRAO));
    const dados = Object.assign(base, lido);
    for (const k of ["geo", "protecao", "flood", "sala", "configRadio", "relay", "preferencias", "player", "widgets", "autodj", "opcoesIntervalo", "horaMinutos"])
      dados[k] = Object.assign({}, STREAMING_PADRAO[k], lido[k] || {});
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

/* ---------- vigia da hora certa com minutos ----------
   Arquivo gravado não sabe o minuto, então quem fala a hora certa com
   minutos é o painel: ele vigia o tocando-agora, conta as músicas
   (ignora vinheta/hora/comercial) e a cada X músicas coloca na fila
   (POST /queue, mesmo caminho do Disparar Conteúdo) o arquivo
   hora-certa-minutos/hora-HH-MM.mp3 do minuto em que ele vai tocar —
   calculado pelo tempo que falta da música atual. Os arquivos ficam
   na playlist "Hora Certa Minutos" (nunca toca sozinha). Se a playlist
   ainda não existir no servidor, o vigia fica desligado e a tela avisa
   o passo que falta — nunca finge que está falando. Se o vigia cair,
   a rádio segue normal, só não fala a hora. */
const RE_HORA_MINUTOS = /^hora certa minutos$/i;
const PASTA_HORA_MINUTOS = "hora-certa-minutos";
const vigia = { ultimaMusica: null, contadas: 0, idsHora: null, idsQuando: 0, rodando: false };
function ehJingle(np) {
  const s = (np && np.song) || {};
  const texto = ((s.title || "") + " " + (s.artist || "") + " " + (np.playlist || "")).toLowerCase();
  return /vinheta|hora certa|comercial|spot|jingle/.test(texto);
}
function minutoAlvo(np, agoraMs) {
  const falta = Math.max(0, (Number(np.duration) || 0) - (Number(np.elapsed) || 0));
  const quando = new Date((agoraMs || Date.now()) + falta * 1000);
  const partes = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo",
    hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(quando);
  const pega = t => (partes.find(p => p.type === t) || {}).value || "00";
  return { hora: pega("hour") === "24" ? "00" : pega("hour"), minuto: pega("minute"), faltaSeg: Math.round(falta) };
}
async function idsHoraMinutos() {
  if (vigia.idsHora && Date.now() - vigia.idsQuando < 10 * 60 * 1000) return vigia.idsHora;
  const d = await azura("GET", S + "/files/list?currentDirectory=" + encodeURIComponent(PASTA_HORA_MINUTOS));
  const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
  const mapa = {};
  for (const i of itens) {
    const m = String(i.name || i.path || "").toLowerCase().match(/hora-(\d{2})-(\d{2})\.mp3$/);
    if (m && i.id) mapa[m[1] + ":" + m[2]] = i.id;
  }
  vigia.idsHora = mapa; vigia.idsQuando = Date.now();
  return mapa;
}
async function dispararHoraMinutos(np) {
  const alvo = minutoAlvo(np || {});
  const ids = await idsHoraMinutos();
  const id = ids[alvo.hora + ":" + alvo.minuto];
  if (!id) throw new Error("Não achei o arquivo hora-" + alvo.hora + "-" + alvo.minuto +
    ".mp3 na pasta " + PASTA_HORA_MINUTOS + " do servidor. Suba a pasta hora-certa-minutos primeiro.");
  await azura("POST", S + "/queue", { media_id: id });
  return alvo;
}
async function playlistHoraMinutos() {
  const lista = await listarPlaylists();
  return lista.find(p => RE_HORA_MINUTOS.test(String(p.name || "").trim())) || null;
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
    if (primeira || ehJingle(np)) return;
    vigia.contadas++;
    const frequencia = Math.min(100, Math.max(1, Number(cfg.frequencia) || 5));
    if (vigia.contadas < frequencia) return;
    vigia.contadas = 0;
    try {
      const alvo = await dispararHoraMinutos(np);
      const dados = lerStreaming();
      dados.horaMinutos.ultimoDisparo = { quando: new Date().toISOString(),
        horaFalada: alvo.hora + ":" + alvo.minuto };
      dados.horaMinutos.ultimoErro = null;
      salvarStreaming(dados);
      logPainel("Hora certa com minutos disparada: " + alvo.hora + ":" + alvo.minuto + ".");
    } catch (e) {
      const dados = lerStreaming();
      dados.horaMinutos.ultimoErro = e.message;
      salvarStreaming(dados);
    }
  } catch {} finally { vigia.rodando = false; }
}
setInterval(passoVigia, 20000).unref();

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

    /* ===== Playlists: criar, editar tudo, músicas, excluir, duplicar =====
       O Alex edita tudo pelo painel, igual ao de referência: nome,
       descrição, tipo, ordem, peso, vinheta, frequência, opções,
       agendamento e as músicas. Salvar preserva campos que a tela não
       mostra (busca a playlist e devolve como está, mudando só o editado). */
    const TIPOS_PLAYLIST = ["default", "once_per_x_songs", "once_per_x_minutes", "once_per_hour", "advanced"];
    const ORDENS_PLAYLIST = ["shuffle", "random", "sequential"];
    function validarPlaylist(b, parcial) {
      const corpo = {};
      if (!parcial || b.nome !== undefined) {
        corpo.name = textoLimpo(b.nome, 120);
        if (!corpo.name) return { erro: "Dê um nome para a playlist." };
      }
      if (b.descricao !== undefined) corpo.description = textoLimpo(b.descricao, 500);
      if (b.tipo !== undefined) {
        if (!TIPOS_PLAYLIST.includes(b.tipo)) return { erro: "Escolha um tipo de playlist válido." };
        corpo.type = b.tipo;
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
    const mPlaylist = rota.match(/^\/painel\/api\/playlists\/(\d+)\/(toggle|reshuffle)$/);
    if (mPlaylist && req.method === "POST")
      return json(res, 200, await azura("POST", S + "/playlist/" + mPlaylist[1] + "/" + mPlaylist[2]));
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
        minutos: Object.assign({}, lerStreaming().horaMinutos,
          { playlistExiste: lista.some(p => RE_HORA_MINUTOS.test(String(p.name || "").trim())) }),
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
      const dados = lerStreaming();
      dados.horaMinutos = Object.assign({}, dados.horaMinutos,
        { ligado, frequencia, playlistPronta: !!playlist, atualizadoEm: new Date().toISOString() });
      salvarStreaming(dados);
      vigia.contadas = 0;
      logPainel("Vigia da hora com minutos " + (ligado ? "ligado (a cada " + frequencia + " músicas)" : "desligado") + ".");
      return json(res, 200, { ok: true, minutos: dados.horaMinutos,
        mensagem: ligado
          ? "Tudo certo! Hora certa com minutos ligada: fala a cada " + frequencia + " músicas, com hora e minutos."
          : "Vigia da hora com minutos desligado. As playlists antigas continuam como estão." });
    }
    /* Testar agora: coloca na fila o arquivo do minuto em que vai tocar */
    if (rota === "/painel/api/hora-certa/minutos/testar" && req.method === "POST") {
      const playlist = await playlistHoraMinutos().catch(() => null);
      if (!playlist)
        return json(res, 409, { erro: "Ainda falta subir a pasta hora-certa-minutos e criar a playlist \"Hora Certa Minutos\" no servidor. Sem ela não tem o que testar." });
      let np = {};
      try {
        const r = await fetch(AZURA_URL + "/api/nowplaying/" + encodeURIComponent(SHORT_NAME),
          { signal: AbortSignal.timeout(15000) });
        if (r.ok) np = (await r.json()).now_playing || {};
      } catch {}
      const alvo = await dispararHoraMinutos(np);
      logPainel("Teste da hora com minutos: " + alvo.hora + ":" + alvo.minuto + ".");
      return json(res, 200, { ok: true, horaFalada: alvo.hora + ":" + alvo.minuto,
        mensagem: "Tudo certo! Coloquei na fila: quando a música atual acabar, ela fala " +
          alvo.hora + "h" + alvo.minuto + "." });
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
      return azura("POST", S + "/queue", { media_id: mediaId });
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
      const item = { id: novoId(), tipo, texto: textoLimpo(b.texto, 500),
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
        throw new Error("Texto falado: ouça a prévia com a voz do aparelho e grave sua voz (ou envie o áudio) para entrar na fila. O servidor não gera voz sozinho.");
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
      return json(res, 200, { preferencias: dados.preferencias, player: dados.player, widgets: dados.widgets });
    }
    if (rota === "/painel/api/preferencias" && req.method === "POST") {
      const b = await lerJSON(req);
      const dados = lerStreaming();
      if (b.preferencias) dados.preferencias = Object.assign({}, dados.preferencias, {
        telaInicial: b.preferencias.telaInicial === "ouvintes" ? "ouvintes"
          : ["inicio", "dashboard"].includes(b.preferencias.telaInicial) ? "inicio" : dados.preferencias.telaInicial,
        mostrarAtalho: (b.preferencias.mostrarAtalho ?? b.preferencias.atalho) !== false,
        idioma: "pt-BR", fuso: "America/Sao_Paulo"
      });
      if (b.player) dados.player = Object.assign({}, dados.player, {
        modelo: textoLimpo(b.player.modelo, 30) || dados.player.modelo,
        cor: corValida(b.player.cor, dados.player.cor),
        popup: !!b.player.popup, responsivo: b.player.responsivo !== false,
        autoplay: false, redes: b.player.redes !== false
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

    /* Utilitários: link MP3 direto, renomear na biblioteca */
    if (rota === "/painel/api/utilitario-link-mp3" && req.method === "POST") {
      const b = await lerJSON(req);
      const u = urlPublicaSegura(b.url);
      if (!u || !/\.(mp3|m4a|aac|ogg|wav)(\?|$)/i.test(u.pathname + u.search))
        return json(res, 400, { erro: "Cole o link direto de um arquivo de áudio seu (terminando em .mp3, .m4a, .aac, .ogg ou .wav)." });
      const r = await fetch(u, { signal: AbortSignal.timeout(60000) });
      if (!r.ok) return json(res, 502, { erro: "O link respondeu com erro " + r.status + "." });
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > MAX_UPLOAD)
        return json(res, 400, { erro: "Arquivo vazio ou maior que 60 MB." });
      const nome = path.basename(decodeURIComponent(u.pathname)) || "musica.mp3";
      const resultado = await azura("POST", S + "/files", { path: nome, file: buf.toString("base64") });
      logPainel("Música importada por link direto: " + nome + ".");
      return json(res, 201, { ok: true, arquivo: resultado,
        mensagem: "Tudo certo! \"" + nome + "\" entrou na sua biblioteca. Coloque numa playlist para tocar." });
    }
    if (rota === "/painel/api/renomear-arquivo" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id);
      const novoNome = textoLimpo(b.novoNome, 160);
      if (!id || !novoNome) return json(res, 400, { erro: "Escolha o arquivo e o novo nome." });
      const atual = await azura("GET", S + "/file/" + id);
      const resultado = await azura("PUT", S + "/file/" + id, { title: novoNome });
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
      logPainel("Metadados editados: \"" + (corpo.title || id) + "\".");
      return json(res, 200, { ok: true, arquivo: conferido,
        mensagem: "Tudo certo! Metadados salvos no servidor." +
          (b.ano ? " O ano (" + textoLimpo(b.ano, 4) + ") fica no arquivo original: este servidor não expôs esse campo para edição." : "") });
    }
    if (rota === "/painel/api/arquivo-apagar" && req.method === "POST") {
      const b = await lerJSON(req);
      const id = Number(b.id || b.arquivoId);
      if (!id || b.confirmar !== true) return json(res, 400, { erro: "Confirme para apagar o arquivo do servidor." });
      await azura("DELETE", S + "/file/" + id);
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
        for (const item of (pl.schedule_items || [])) {
          agendamentos.push({ playlistId: pl.id, playlist: pl.name, ligada: !!pl.is_enabled,
            inicio: item.start_time, fim: item.end_time, dias: item.days || [],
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
      const campanha = { id: novoId(), nome: textoLimpo(b.nome, 80),
        frequencia: Math.min(100, Math.max(1, Number(b.frequencia) || 6)),
        ativa: b.ativa !== false, criadoEm: new Date().toISOString() };
      if (!campanha.nome) return json(res, 400, { erro: "Dê um nome para a campanha." });
      let aplicado = false, erro = null;
      try {
        const lista = await listarPlaylists();
        let com = lista.find(p => /^comerciais$/i.test(String(p.name || "").trim()));
        if (!com) com = await azura("POST", S + "/playlists", { name: "Comerciais" });
        await atualizarPlaylist(com.id, { type: "once_per_x_songs",
          play_per_songs: campanha.frequencia, is_enabled: campanha.ativa });
        aplicado = true;
      } catch (e) { erro = e.message; }
      campanha.aplicado = aplicado;
      dados.campanhas.unshift(campanha);
      salvarStreaming(dados);
      logPainel("Campanha de comerciais \"" + campanha.nome + "\" salva.");
      return json(res, 201, { ok: true, campanha, campanhas: dados.campanhas,
        mensagem: aplicado
          ? "Tudo certo! Campanha salva: um comercial a cada " + campanha.frequencia + " músicas. Envie os áudios em Campanhas → Enviar comercial."
          : "Campanha salva no painel, mas a frequência ainda não foi aplicada no servidor: " + (erro || "tente de novo.") });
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
<div style="display:flex;gap:10px;justify-content:center;margin-top:18px;flex-wrap:wrap">
<button class="reacao" onclick="reagir('curtida')">👍 Curti</button>
<button class="reacao" onclick="reagir('naoCurtida')">👎 Não curti</button>
<button class="reacao" onclick="compartilhar()">↗ Compartilhar</button>
</div>
<style>.reacao{padding:12px 18px;border-radius:999px;border:1px solid ${st.borda};background:${st.cartao};color:${st.texto};font-weight:700;cursor:pointer}</style>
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
        corpo = '<div class="item"><b>04:45</b> SERTANEJOS 2024-2025</div>' +
          '<div class="item"><b>Sáb/Dom 14:00</b> Musicas De Pagode</div>' +
          '<div class="item"><b>18:00</b> Dance</div><div class="item"><b>22:00</b> Internacional</div>' +
          '<p class="mut">Horário de Brasília. A grade troca sozinha.</p>';
      } else if (tipo === "historico") {
        titulo = "🎧 Últimas músicas";
        corpo = '<div id="lista"><p class="mut">Carregando…</p></div>' +
          '<script>function esc(t){return String(t||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");}' +
          'fetch("/painel/api/agora").then(function(r){return r.json();}).then(function(d){' +
          'var h=(d.song_history||[]).slice(0,8);' +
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
      const modelo = ["classico", "escuro", "claro"].includes(url.searchParams.get("modelo"))
        ? url.searchParams.get("modelo") : "classico";
      const corParam = /^#[0-9a-fA-F]{6}$/.test(url.searchParams.get("cor") || "")
        ? url.searchParams.get("cor") : null;
      const fundo = corParam || (modelo === "claro" ? "#ffffff" : modelo === "escuro" ? "#0a0a0a" : app.cor);
      const texto = modelo === "claro" ? "#141a2e" : "#ffffff";
      const logo = app.logoUrl || "/logo.png";
      let corpo = "";
      if (p === "/app/player") {
        corpo = '<img src="' + escHtml(logo) + '" alt="" style="width:64px;height:64px;border-radius:50%;object-fit:cover">' +
          '<div style="flex:1;min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escHtml(app.nome) + '</b>' +
          '<span id="t" style="opacity:.85;font-size:14px">Toque no play para ouvir</span></div>' +
          '<button id="b" aria-label="Ouvir" style="width:64px;height:64px;border-radius:50%;border:none;background:' + escHtml(app.cor2) + ';color:#1a1206;font-size:26px;cursor:pointer">▶</button>' +
          (url.searchParams.get("redes") === "1"
            ? '<div style="display:flex;gap:10px;font-size:13px;font-weight:700">' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://instagram.com/radiooliveira2015">Instagram</a>' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://x.com/Radiooliveira15">X</a>' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://facebook.com/100022133559026">Facebook</a>' +
              '<a style="color:inherit" target="_blank" rel="noopener" href="https://wa.me/5527997086521">WhatsApp</a></div>'
            : "") +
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
   Texto falado e YouTube não executam sozinhos (sem voz no servidor);
   ficam marcados com o motivo, sem fingir que tocaram. */
setInterval(async () => {
  try {
    const dados = lerStreaming();
    const vencidos = dados.disparos.filter(d => d.estado === "agendado" && d.quando &&
      new Date(d.quando).getTime() <= Date.now());
    if (!vencidos.length) return;
    for (const item of vencidos) {
      try {
        if ((item.tipo === "musica" || item.tipo === "audio") && item.arquivoId) {
          await azura("POST", S + "/queue", { media_id: item.arquivoId });
          item.estado = "feito"; item.resultado = "Colocado na fila no horário agendado.";
        } else if (item.tipo === "hora-certa") {
          const hora = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false })
            .format(new Date()).padStart(2, "0");
          const d = await azura("GET", S + "/files/list?currentDirectory=" + encodeURIComponent("hora-certa"));
          const itens = Array.isArray(d) ? d : (d.files || d.items || d.rows || []);
          const arq = itens.find(i => String(i.name || i.path || "").toLowerCase().endsWith("hora-" + hora + ".mp3"));
          if (!arq || !arq.id) throw new Error("Arquivo da hora certa não encontrado.");
          await azura("POST", S + "/queue", { media_id: arq.id });
          item.estado = "feito"; item.resultado = "Hora certa colocada na fila no horário agendado.";
        } else {
          item.estado = "erro";
          item.resultado = "Este tipo não toca sozinho no servidor (texto/YouTube). Envie o áudio para agendar.";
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
  if(a.paused){if(!a.src)a.src=${JSON.stringify(STREAM_URL)};
    a.play().then(function(){b.textContent="⏸ Pausar a rádio";});}
  else{a.pause();a.removeAttribute("src");a.load();b.textContent="▶ Ouvir a rádio";}
}
</script></body></html>`;
}

module.exports = { tratar, tratarApp, sessaoValida };
