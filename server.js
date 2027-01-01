// Radiooliveira2015 — site standalone (zero dependências, só Node.js)
// Porta: variável PORT. Dados: variável DATA_DIR (padrão ./data), arquivo db.json.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
let FFMPEG = 'ffmpeg';
try { FFMPEG = require('ffmpeg-static') || 'ffmpeg'; } catch {}
// Painel RO2015 STREAMING em /painel (separado, sem link público, só o Alex)
const painel = require('./painel');
// Fábrica do Alex: conta + progresso em /api/fabrica/
const { tratarFabrica } = require('./fabrica-conta');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const VISITAS_BASE = 16525980;
// Servidor próprio do Alex (autorizado por ele em 2026-12-18).
// O público só vê radiooliveira2015.com.br/radio.mp3 (redirect abaixo);
// o endereço do servidor fica só aqui no código.
const STREAM_URL = 'https://perch-26293.masterdaweb.net/listen/radiooliveira2015_/radio.mp3';
const AGORA_URL = 'https://perch-26293.masterdaweb.net/api/nowplaying/radiooliveira2015_';

const TOP10 = [
  ['Jó Do Pó ao Ouro', 'Trap Gospel', '2_aR3wISlqo'],
  ['Fé de Jó', 'Trap Gospel', 'HT3xZTsLpyM'],
  ['José do Egito – Do Poço ao Palácio', 'Trap Gospel', 'cuvmdi3aOoY'],
  ['Eu não morri no poço', 'Trap Gospel', 'cuvmdi3aOoY'],
  ['Vinde a Mim', 'Mister Robson', 'Em1Zub-Hik0'],
  ['Fé e Superação', 'Trap Gospel', 'sbVvBT3nCk0'],
  ['Jó Fé Sob Cinzas', 'Trap Gospel', 'r5G5l8-97RY'],
  ['Sadraque, Mesaque e Abednego', 'Trap Gospel', '3yJHsJxREvo'],
  ['Tá Doendo, Mas Vai Passar', 'Trap Gospel', 'E-1MpVs5ZaM'],
  ['Seja Forte e Corajoso', 'Trap Gospel', '4AbuUv5hkz8'],
];

function padrao() {
  return {
    config: {
      aviso: 'AO VIVO — Radiooliveira2015, a melhor web rádio do Brasil!',
      slogan: 'A melhor web rádio do Brasil — sertanejo o dia todo',
      locutor: 'Alex Oliveira',
      locutorEstilo: 'Sertanejo',
      locutorHorario: '06:00 – 22:00',
      ouvinteMes: 'Lex&cine',
      enquetePergunta: 'O que achou do novo site?',
      enqueteOpcoes: ['Ótimo', 'Bom', 'Ruim'],
    },
    videos: [
      { id: 'PbVTI39g5LQ', titulo: 'Hoje Eu Quero Te Amar' },
      { id: 'nIq0rHe7414', titulo: 'Zé Henrique & Gabriel, Gusttavo Lima - A Gente Separou e Não Sabe' },
      { id: 'eAIivxKZYZw', titulo: 'Grupo Menos É Mais, Simone Mendes - P do Pecado (Ao Vivo)' },
      { id: 'FCMyTR1SJM8', titulo: 'Zé Felipe, Ana Castela - Sua Boca Mente (Clipe Oficial)' },
    ],
    noticias: [],
    pedidos: [],
    recados: [],
    anunciantes: [],
    ouvintes: [],
    videosSociais: [],
    videosCelular: [],
    appsDownload: [{ id: 'app-android', nome: 'App Android', link: 'https://play.google.com/store/apps/details?id=com.shoutcast.stm.radiooliveira' }, { id: 'app-novo', nome: 'Aplicativo novo', link: '/Radiooliveira2015.apk' }],
    appsIngles: [
      { id: 'bara', nome: 'Bara', descricao: 'Aprenda inglês, espanhol, francês, italiano e matemática conversando com a Bara, a capivara que fala, escuta e corrige você na hora — nos níveis básico, médio e avançado. 🇺🇸', imagem: '/bara-icone.png', linkSite: 'https://bara-server-production-29e04c98.up.railway.app', apkLink: '/Bara.apk?v=4.7', arquivoApk: '', apkNome: '', visivel: true },
      { id: 'falaai', nome: 'FalaAí / Luna', descricao: 'Aprenda idiomas e matemática conversando com a Luna, a corujinha que fala e escuta você — nos níveis básico, médio e avançado. 🇺🇸', imagem: '/falaai-icone.png', linkSite: 'https://web-production-feb36d4b.up.railway.app', apkLink: '/FalaAi.apk?v=5.0', arquivoApk: '', apkNome: '', visivel: true },
      { id: 'tico', nome: 'Tico', descricao: 'Aprenda inglês, espanhol, francês, italiano e matemática conversando com o Tico, que fala, escuta e corrige você na hora — nos níveis básico, médio e avançado. 🇺🇸', imagem: '/tico-icone.jpg', linkSite: 'https://tico-server-production.up.railway.app', apkLink: '/Tico.apk?v=1.0', arquivoApk: '', apkNome: '', visivel: true },
    ],
    fotosAlbum: [],
    top10: TOP10.map(([titulo, artista, video]) => ({ titulo, artista, video: video || '' })),
    grade: [
      { nome: 'Alex Oliveira', estilo: 'Sertanejo 2024 e 2025', inicio: '04:00', fim: '20:00', dias: [1, 2, 3, 4, 5] },
      { nome: 'Alex Oliveira', estilo: 'Sertanejo 2024 e 2025', inicio: '04:00', fim: '16:00', dias: [0, 6] },
      { nome: 'Alex Oliveira', estilo: 'Musicas De Pagode', inicio: '16:00', fim: '18:00', dias: [0, 6] },
      { nome: 'Alex Oliveira', estilo: 'Sertanejo 2024 e 2025', inicio: '18:00', fim: '20:00', dias: [0, 6] },
      { nome: 'Alex Oliveira', estilo: 'Dance', inicio: '20:00', fim: '22:00', dias: [0, 1, 2, 3, 4, 5, 6] },
      { nome: 'Alex Oliveira', estilo: 'Internacional', inicio: '22:00', fim: '04:00', dias: [0, 1, 2, 3, 4, 5, 6] },
    ],
    votos: { 'Ótimo': 1219, 'Bom': 0, 'Ruim': 0 },
    visitas: VISITAS_BASE,
    admin: { pinHash: null, salt: null, emailRecuperacao: 'radiooliveira2014@gmail.com', falhas: 0, travadoAte: 0 },
  };
}

let db = padrao();
let migrarEnquete = false;
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    const lido = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db = Object.assign(padrao(), lido);
    db.config = Object.assign(padrao().config, lido.config || {});
    db.admin = Object.assign(padrao().admin, lido.admin || {});
    if (!Array.isArray(db.anunciantes)) db.anunciantes = [];
    if (!Array.isArray(db.ouvintes)) db.ouvintes = [];
    if (!Array.isArray(db.videosSociais)) db.videosSociais = [];
    if (!Array.isArray(db.videosCelular)) db.videosCelular = [];
    if (!Array.isArray(db.appsDownload)) db.appsDownload = [{ id: 'app-android', nome: 'App Android', link: 'https://play.google.com/store/apps/details?id=com.shoutcast.stm.radiooliveira' }, { id: 'app-novo', nome: 'Aplicativo novo', link: '/Radiooliveira2015.apk' }];
    if (!Array.isArray(db.appsIngles)) db.appsIngles = padrao().appsIngles;
    // Bara v3.2 (níveis básico/médio/avançado): atualiza a descrição antiga
    // e garante o botão do iPhone (site) e o APK do Android, sem apagar
    // edição feita pelo Alex na Área (só troca o texto padrão antigo).
    // 31/12/2026: Bara v4.7, Luna/FalaAí v5.0 e Tico v1.0 no site e no
    // app da rádio (que lê esta mesma lista). Atualiza os links salvos no
    // volume e acrescenta o Tico se ainda não existir, sem apagar edições
    // do Alex na Área além do link do APK padrão.
    padrao().appsIngles.forEach((pad) => {
      let a = db.appsIngles.find((x) => x.id === pad.id);
      if (!a) { db.appsIngles.push({ ...pad }); migrarEnquete = true; return; }
      if (!a.descricao || a.descricao.startsWith('Aprenda inglês conversando com a Bara') || a.descricao.startsWith('Aprenda idiomas conversando com a Luna')) a.descricao = pad.descricao;
      if (!a.imagem) a.imagem = pad.imagem;
      if (!a.linkSite) a.linkSite = pad.linkSite;
      if (!a.arquivoApk && (!a.apkLink || a.apkLink.startsWith(pad.apkLink.split('?')[0]))) a.apkLink = pad.apkLink;
      if (a.visivel === false && pad.id !== 'bara') { a.visivel = true; migrarEnquete = true; }
    });
    if (!Array.isArray(db.fotosAlbum)) db.fotosAlbum = [];
    if (!Array.isArray(db.grade) || !db.grade.length) db.grade = padrao().grade;
    if (db.grade.length === 2 && db.grade[0].inicio === '06:00' && db.grade[0].fim === '22:00' && !db.grade[0].dias) db.grade = padrao().grade;
    if (db.grade.some((g) => g.estilo === 'Sertanejo' && g.inicio === '06:00')) db.grade = padrao().grade;
    // Grade nova 30/12/2026: troca também a grade antiga salva no volume.
    // Correção 31/12/2026: Internacional 22:00–04:00 e Sertanejo só às
    // 04:00 (não meia-noite) — migra também a grade salva com fim 00:00.
    if (db.grade.some((g) => (g.estilo === 'Dance' && g.inicio === '18:00') ||
        (g.estilo === 'Musicas De Pagode' && g.inicio === '14:00') ||
        (g.estilo === 'Internacional' && (g.fim === '04:45' || g.fim === '00:00')) ||
        (/^sertanejo/i.test(String(g.estilo || '')) && g.inicio === '00:00'))) {
      db.grade = padrao().grade; migrarEnquete = true;
    }
    // Alex pediu tirar o Sertanejo Batidão (pasta com poucas músicas) da
    // programação: a playlist que toca é SERTANEJOS 2024-2025 (1.581).
    // Corrige também a grade já salva no volume, não só o padrão.
    db.grade.forEach((g) => {
      if (g.nome === 'Radio&oliveira2015') g.nome = 'Alex Oliveira';
      if (/^sertanejo batid/i.test(String(g.estilo || ''))) { g.estilo = 'Sertanejo 2024 e 2025'; migrarEnquete = true; }
      if (/^internacional mp3$/i.test(String(g.estilo || ''))) { g.estilo = 'Internacional'; migrarEnquete = true; }
    });
    if (db.config.locutor === 'Radio&oliveira2015') db.config.locutor = 'Alex Oliveira';
    if (Array.isArray(db.top10)) db.top10.forEach((m, i) => { if (!m.video && TOP10[i] && m.titulo === TOP10[i][0]) m.video = TOP10[i][2] || ''; });
    if (!Array.isArray(db.top10) || db.top10.length !== 10) db.top10 = TOP10.map(([titulo, artista, video]) => ({ titulo, artista, video: video || '' }));
    if (!db.visitas || db.visitas < VISITAS_BASE) db.visitas = VISITAS_BASE;
    // Migração única da enquete: troca a enquete antiga de estilos pela
    // enquete real do site atual ("O que achou do novo site?", 1219 votos).
    const opsAntigas = (lido.config && lido.config.enqueteOpcoes) || [];
    if (db.config.enquetePergunta === 'Qual estilo você mais gosta de ouvir na rádio?'
        || opsAntigas.includes('Sertanejo') || opsAntigas.includes('Gospel')) {
      db.config.enquetePergunta = 'O que achou do novo site?';
      db.config.enqueteOpcoes = ['Ótimo', 'Bom', 'Ruim'];
      db.votos = { 'Ótimo': 1219, 'Bom': 0, 'Ruim': 0 };
      migrarEnquete = true;
    }
  }
} catch (e) { console.error('Erro ao ler banco:', e.message); }

let salvarTimer = null;
function salvar() {
  clearTimeout(salvarTimer);
  salvarTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
      fs.renameSync(tmp, DB_FILE);
    } catch (e) { console.error('Erro ao salvar banco:', e.message); }
  }, 150);
}
if (migrarEnquete) salvar();

// ---- Vídeos do celular: converter para H.264 (toca na Roku e em tudo) ----
// Vídeo de celular costuma vir HEVC/H.265, que Roku HD não decodifica.
// Toda conversão gera MP4 H.264 High yuv420p + AAC 128k, faststart,
// no máximo 720 no lado maior (vertical continua vertical).
let filaConversao = Promise.resolve();
function enfileirarConversao(tarefa) {
  const p = filaConversao.then(tarefa, tarefa);
  filaConversao = p.catch(() => {});
  return p;
}
function rodarFfmpeg(args, timeoutMs) {
  return new Promise((resolve) => {
    let saida = '';
    let ff;
    try { ff = spawn(FFMPEG, args); } catch { return resolve({ ok: false, saida }); }
    const timer = setTimeout(() => { try { ff.kill('SIGKILL'); } catch {} }, timeoutMs);
    ff.stderr.on('data', (d) => { saida += d; if (saida.length > 200000) saida = saida.slice(-100000); });
    ff.on('error', () => { clearTimeout(timer); resolve({ ok: false, saida }); });
    ff.on('close', (codigo) => { clearTimeout(timer); resolve({ ok: codigo === 0, saida }); });
  });
}
async function infoVideo(arquivo) {
  const r = await rodarFfmpeg(['-nostdin', '-i', arquivo], 30000);
  const v = /Video:\s*([a-z0-9]+).*?(\d{2,5})x(\d{2,5})/i.exec(r.saida);
  const a = /Audio:\s*([a-z0-9]+)/i.exec(r.saida);
  if (!v) return null;
  return { codec: v[1].toLowerCase(), largura: +v[2], altura: +v[3], audio: a ? a[1].toLowerCase() : '' };
}
// Converte `origem` e substitui atomicamente por MP4 H.264.
// Retorna o nome final do arquivo, ou null se falhar (original intacto).
async function converterVideoRoku(origem) {
  const info = await infoVideo(origem);
  if (!info) return null;
  const jaBom = info.codec === 'h264' && (info.audio === 'aac' || !info.audio)
    && Math.max(info.largura, info.altura) <= 720 && /\.mp4$/i.test(origem);
  if (jaBom) return path.basename(origem);
  const destinoFinal = origem.replace(/\.(mp4|webm|mov|m4v)$/i, '') + '.mp4';
  const tmp = destinoFinal + '.convertendo.mp4';
  try { fs.unlinkSync(tmp); } catch {}
  const r = await rodarFfmpeg(['-nostdin', '-loglevel', 'error', '-y', '-i', origem,
    '-map', '0:v:0', '-map', '0:a?',
    '-vf', "scale='if(gt(iw,ih),min(720,iw),-2)':'if(gt(iw,ih),-2,min(720,ih))'",
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-crf', '23', '-preset', 'veryfast',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp], 8 * 60 * 1000);
  const infoNovo = r.ok ? await infoVideo(tmp) : null;
  let tamanho = 0;
  try { tamanho = fs.statSync(tmp).size; } catch {}
  if (!r.ok || !infoNovo || infoNovo.codec !== 'h264' || !tamanho) {
    try { fs.unlinkSync(tmp); } catch {}
    console.error('Conversão de vídeo falhou, mantendo original:', path.basename(origem));
    return null;
  }
  fs.renameSync(tmp, destinoFinal); // substituição atômica
  if (destinoFinal !== origem) { try { fs.unlinkSync(origem); } catch {} }
  return path.basename(destinoFinal);
}
// Vídeos antigos: converte uma vez na subida, marcando no banco.
async function converterVideosAntigos() {
  for (const v of db.videosCelular || []) {
    if (!v || !v.arquivo || v.convertidoRoku) continue;
    const arquivo = path.join(DATA_DIR, 'videos', path.basename(v.arquivo));
    if (!fs.existsSync(arquivo)) { v.convertidoRoku = true; continue; }
    const nome = await enfileirarConversao(() => converterVideoRoku(arquivo));
    if (nome) { v.arquivo = nome; v.convertidoRoku = true; salvar(); }
  }
}

// presença (online) e sessões da área: só em memória
const presenca = new Map(); // sid -> última vez visto (ms)
const contados = new Map(); // sid -> quando contou visita
const pedidosLimite = new Map(); // resumo da chave -> horários dos pedidos
const sessoes = new Map(); // token -> expira (ms)

function onlineAgora() {
  const limite = Date.now() - 45000;
  let n = 0;
  for (const [sid, t] of presenca) { if (t >= limite) n++; else presenca.delete(sid); }
  return Math.max(n, 1);
}

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 64).toString('hex');
}
function pinValido(pin) { return /^\d{6}$/.test(String(pin || '')); }
function conferePin(pin) {
  if (!db.admin.pinHash || !db.admin.salt) return false;
  const h = Buffer.from(hashPin(pin, db.admin.salt), 'hex');
  const guardado = Buffer.from(db.admin.pinHash, 'hex');
  return h.length === guardado.length && crypto.timingSafeEqual(h, guardado);
}
function definePin(pin) {
  db.admin.salt = crypto.randomBytes(16).toString('hex');
  db.admin.pinHash = hashPin(pin, db.admin.salt);
  db.admin.falhas = 0; db.admin.travadoAte = 0;
  salvar();
}
function novaSessao() {
  const token = crypto.randomBytes(32).toString('hex');
  sessoes.set(token, Date.now() + 12 * 3600 * 1000);
  return token;
}
function sessaoOk(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const exp = sessoes.get(token);
  if (!exp || exp < Date.now()) { sessoes.delete(token); return false; }
  return true;
}

function texto(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function idNovo() { return Date.now().toString(36) + crypto.randomBytes(4).toString('hex'); }

function responde(res, status, obj) {
  const corpo = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(corpo);
}
const LIMITE_CORPO = 3 * 1024 * 1024; // 3MB (foto de anunciante/ouvinte em base64)
function leCorpo(req) {
  return new Promise((resolve) => {
    let dados = '';
    let grande = false;
    req.on('data', (c) => {
      if (grande) return;
      dados += c;
      if (dados.length > LIMITE_CORPO) { grande = true; dados = ''; }
    });
    req.on('end', () => {
      if (grande) return resolve({ __grande: true });
      try { resolve(JSON.parse(dados || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}
function imagemValida(v, obrigatoria) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return obrigatoria ? null : '';
  if (s.length > 1500000) return null;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) return s;
  if (/^https:\/\/[^\s"'<>]+$/.test(s) && s.length <= 500) return s;
  return null;
}
function linkAppValido(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if ((/^https?:\/\/[^\s"'<>]+$/.test(s) || /^\/[^\s"'<>]*$/.test(s)) && s.length <= 500) return s;
  return null;
}
function linkValido(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^https?:\/\/[^\s"'<>]+$/.test(s) && s.length <= 500) return s;
  const digitos = s.replace(/\D/g, '');
  if (digitos.length >= 10 && digitos.length <= 13) return 'https://wa.me/' + (digitos.length <= 11 ? '55' + digitos : digitos);
  return null;
}

// "Tocando agora" do servidor próprio, com cache de 10s.
// Etiqueta corrompida (ÿ/þ), vinheta e hora certa não aparecem como
// música: mostra a programação, igual ao canal Roku.
function programacaoAgora(playlist) {
  const pl = String(playlist || '').toLowerCase();
  if (/pagode/.test(pl)) return 'Pagode ao vivo';
  if (/dance/.test(pl)) return 'Dance ao vivo';
  if (/internacional/.test(pl)) return 'Internacional ao vivo';
  if (/sertanej/.test(pl)) return 'Sertanejo ao vivo';
  // Sem playlist conhecida, vale a grade pelo horário de Brasília.
  try {
    const partes = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    const dias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const min = (+partes.find((x) => x.type === 'hour').value % 24) * 60 + (+partes.find((x) => x.type === 'minute').value);
    const dia = dias[partes.find((x) => x.type === 'weekday').value];
    if (min >= 22 * 60 || min < 4 * 60) return 'Internacional ao vivo';
    if (min >= 20 * 60) return 'Dance ao vivo';
    if (min >= 16 * 60 && min < 18 * 60 && (dia === 0 || dia === 6)) return 'Pagode ao vivo';
    return 'Sertanejo ao vivo';
  } catch { return 'Radiooliveira2015 ao vivo'; }
}
function limpaAgora(j) {
  const padrao = { ok: false, musica: 'Programação ao vivo', artista: '', titulo: 'Programação ao vivo' };
  if (!j || typeof j !== 'object') return padrao;
  if (j.live && j.live.is_live) {
    const quem = String(j.live.streamer_name || '').trim();
    return { ok: true, musica: 'Ao vivo com ' + (quem || 'Alex Oliveira'), artista: quem || 'Alex Oliveira', titulo: 'Ao vivo na Radiooliveira2015' };
  }
  const np = j.now_playing || {};
  const song = np.song || {};
  const artista = String(song.artist || '').trim();
  const titulo = String(song.title || '').trim();
  const texto = String(song.text || '').trim();
  const playlist = String(np.playlist || '');
  const corrompido = /[ÿþ�]/.test(artista + titulo + texto);
  const vinheta = /vinheta|hora[ -]?certa|disparo|spot|jingle/i.test(playlist)
    || /^(vinheta|hora)[-_ ]?\d/i.test(titulo)
    || /^(vinheta|hora)[-_ ]?\d/i.test(texto);
  if (corrompido || vinheta || (!titulo && !texto)) {
    const prog = programacaoAgora(playlist);
    return { ok: true, musica: prog, artista: '', titulo: prog };
  }
  const tit = titulo || texto;
  return { ok: true, musica: artista ? artista + ' - ' + tit : tit, artista, titulo: tit };
}
let agoraCache = { quando: 0, dados: null };
function buscaAgora() {
  if (Date.now() - agoraCache.quando < 10000 && agoraCache.dados) return Promise.resolve(agoraCache.dados);
  return new Promise((resolve) => {
    const req = httpsGet(AGORA_URL, (txt) => {
      let dados = { ok: false, musica: 'Programação ao vivo', artista: '', titulo: 'Programação ao vivo' };
      try { dados = limpaAgora(JSON.parse(txt)); } catch {}
      agoraCache = { quando: Date.now(), dados };
      resolve(dados);
    });
    req.on('error', () => resolve(agoraCache.dados || { ok: false, musica: 'Programação ao vivo', artista: '', titulo: 'Programação ao vivo' }));
  });
}
const https = require('https');
function httpsGet(url, cb) {
  const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Radiooliveira2015-site)' }, timeout: 8000 }, (r) => {
    let txt = '';
    r.on('data', (c) => { txt += c; });
    r.on('end', () => cb(txt));
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  return req;
}

// Busca a capa (miniatura) do vídeo do TikTok/Kwai a partir do link,
// inclusive link curto (vt.tiktok.com). Devolve {capa, embedId}.
function buscaCapa(link) {
  return new Promise((resolve) => {
    const fim = (v) => resolve(v || { capa: '', embedId: '' });
    const timer = setTimeout(() => fim(), 9000);
    const pronto = (v) => { clearTimeout(timer); fim(v); };
    if (/tiktok/i.test(link)) {
      const r = httpsGet('https://www.tiktok.com/oembed?url=' + encodeURIComponent(link), (txt) => {
        try {
          const j = JSON.parse(txt);
          const m = String(j.html || '').match(/player\/v1\/(\d+)/) || String(link).match(/\/video\/(\d+)/);
          const embedId = j.embed_product_id || (m ? m[1] : '');
          pronto({ capa: j.thumbnail_url || '', embedId });
        } catch { pronto(); }
      });
      r.on('error', () => pronto());
    } else {
      // Kwai e outros: lê o og:image da página do vídeo
      const segue = (url, voltas) => {
        const r = httpsGet(url, (txt) => {
          const og = txt.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)
            || txt.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
          pronto({ capa: og ? og[1].replace(/&amp;/g, '&') : '', embedId: '' });
        });
        r.on('response', (resp) => {
          if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location && voltas < 4) {
            resp.resume(); segue(new URL(resp.headers.location, url).href, voltas + 1);
          }
        });
        r.on('error', () => pronto());
      };
      segue(link, 0);
    }
  });
}

const MIMES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.apk': 'application/vnd.android.package-archive' };

function serveEstatico(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/area' || rel === '/area/') rel = '/area.html';
  if (rel === '/videos' || rel === '/videos/') rel = '/videos.html';
  if (rel === '/tiktok-kwai' || rel === '/tiktok-kwai/') rel = '/tiktok-kwai.html';
  if (rel === '/fotos' || rel === '/fotos/') rel = '/fotos.html';
  if (rel === '/privacidade' || rel === '/privacidade/') rel = '/privacidade.html';
  const arquivo = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!arquivo.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Proibido'); }
  fs.readFile(arquivo, (err, dados) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Página não encontrada'); }
    const ext = path.extname(arquivo).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIMES[ext] || 'application/octet-stream',
      // APK sem cache: senão o celular baixa a versão antiga por até 24h
      'Cache-Control': ext === '.apk' ? 'no-store' : (ext === '.html' ? 'no-cache' : 'public, max-age=86400'),
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(dados);
  });
}

// Notícias de futebol automáticas (ESPN), atualizadas a cada 30 min
let futebolCache = { quando: 0, itens: [] };
let futebolBuscando = false;
function buscaFutebol() {
  // nunca trava a página: devolve o que tem e atualiza em segundo plano
  if (Date.now() - futebolCache.quando < 30 * 60 * 1000 || futebolBuscando) return Promise.resolve(futebolCache.itens);
  futebolBuscando = true;
  return new Promise((resolve) => {
    const r = httpsGet('https://www.espn.com.br/rss', (txt) => {
      const itens = [];
      const blocos = txt.split(/<item>/).slice(1);
      for (const b of blocos) {
        const tit = (b.match(/<title><!\[CDATA\[([\s\S]*?)\]\]>/) || b.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
        const link = (b.match(/<link>([\s\S]*?)<\/link>/) || [])[1];
        if (!tit || !link) continue;
        const t = tit.trim();
        if (/UFC|MMA|boxe|Fórmula 1|F1|NBA|basquete|tênis|golfe|surfe/i.test(t)) continue;
        const desc = ((b.match(/<description><!\[CDATA\[([\s\S]*?)\]\]>/) || [])[1] || '').trim();
        itens.push({ titulo: t, link: link.trim().replace(/^<!\[CDATA\[|\]\]>$/g, ''), resumo: desc, capa: '' });
        if (itens.length >= 8) break;
      }
      // busca a capa (og:image) de cada notícia
      Promise.all(itens.map((n) => new Promise((ok) => {
        let feito = false; const fim = () => { if (!feito) { feito = true; ok(); } };
        try {
          const rr = https.get(n.link, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Radiooliveira2015-site)' }, timeout: 8000 }, (resp) => {
            let html = '';
            resp.on('data', (c) => {
              html += c;
              const og = html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)
                || html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
              if (og) { n.capa = og[1].replace(/&amp;/g, '&'); resp.destroy(); fim(); }
              else if (html.length > 300000) { resp.destroy(); fim(); }
            });
            resp.on('end', fim); resp.on('error', fim);
          });
          rr.on('timeout', () => { rr.destroy(); fim(); });
          rr.on('error', fim);
        } catch { fim(); }
      }))).then(() => {
        if (itens.length) futebolCache = { quando: Date.now(), itens };
        futebolBuscando = false;
        resolve(futebolCache.itens);
      });
    });
    r.on('error', () => { futebolBuscando = false; resolve(futebolCache.itens); });
  });
}

// Acha o vídeo da música no YouTube para tocar ao clicar no Top 10
const videoCache = new Map();
function buscaVideoYoutube(termo) {
  if (videoCache.has(termo)) return Promise.resolve(videoCache.get(termo));
  return new Promise((resolve) => {
    const r = https.get('https://www.youtube.com/results?search_query=' + encodeURIComponent(termo),
      { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36', 'Accept-Language': 'pt-BR,pt;q=0.9', 'Accept-Encoding': 'identity' }, timeout: 15000 },
      (resp) => {
        let txt = ''; let feito = false;
        const fim = () => {
          if (feito) return; feito = true;
          const m = txt.match(/"videoId":"([\w-]{11})"/);
          const id = m ? m[1] : '';
          if (id) videoCache.set(termo, id);
          resolve(id);
        };
        resp.on('data', (c) => { txt += c; if (/"videoId":"[\w-]{11}"/.test(txt) || txt.length > 400000) { resp.destroy(); fim(); } });
        resp.on('end', fim); resp.on('close', fim); resp.on('error', fim);
      });
    r.on('timeout', () => { r.destroy(); resolve(''); });
    r.on('error', () => resolve(''));
  });
}
function youtubeId(link) {
  const m = String(link || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/) || String(link || '').match(/^([\w-]{11})$/);
  return m ? m[1] : '';
}

// Site Home Page do painel RO2015: slogan/aviso salvos em
// DATA_DIR/site-home.json valem tambem aqui na homepage (aplicados nos
// dados do site quando o arquivo muda). O resto da pagina do painel
// (cores, logo, redes, blocos) vive em /painel/home, sem encurtar esta.
let siteHomeMtime = 0;
function aplicarSiteHome() {
  try {
    const arquivo = path.join(DATA_DIR, 'site-home.json');
    const mtime = fs.statSync(arquivo).mtimeMs;
    if (mtime === siteHomeMtime) return;
    siteHomeMtime = mtime;
    const home = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    if (home && typeof home === 'object') {
      db.siteHome = home;
      if (home.slogan) db.config.slogan = String(home.slogan).slice(0, 160);
      if (home.aviso) db.config.aviso = String(home.aviso).slice(0, 200);
      salvar();
    }
  } catch {}
}
function estadoPublico() {
  aplicarSiteHome();
  const opcoes = db.config.enqueteOpcoes || [];
  return {
    config: db.config,
    siteHome: db.siteHome || null,
    stream: '/radio.mp3',
    top10: db.top10,
    grade: db.grade || [],
    videos: db.videos,
    noticias: db.noticias.slice(0, 12),
    futebol: futebolCache.itens,
    recados: db.recados.slice(0, 30).map(({ id, nome, texto: t, quando }) => ({ id, nome, texto: t, quando })),
    anunciantes: db.anunciantes || [],
    ouvintes: db.ouvintes || [],
    videosSociais: db.videosSociais || [],
    videosCelular: db.videosCelular || [],
    appsDownload: db.appsDownload || [],
    appsIngles: (db.appsIngles || []).filter((a) => a.visivel !== false).map((a) => ({
      id: a.id, nome: a.nome, descricao: a.descricao || '', imagem: a.imagem || '',
      linkSite: a.linkSite || '', apkLink: a.arquivoApk ? '/apps-ingles/' + a.arquivoApk : (a.apkLink || ''),
    })),
    fotosAlbum: db.fotosAlbum || [],
    enquete: { pergunta: db.config.enquetePergunta, opcoes: opcoes.map((o) => ({ nome: o, votos: db.votos[o] || 0 })) },
    visitas: db.visitas,
    online: onlineAgora(),
  };
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // Pedidos e recados do site dentro do painel RO2015 (sessão do painel)
    if (p.startsWith('/painel/api/pedidos-recados') || p.startsWith('/painel/api/pedido-') || p.startsWith('/painel/api/recado-')) {
      if (!painel.sessaoValida(req)) return responde(res, 401, { erro: 'Entre no painel para usar esta função.' });
      if (req.method === 'GET' && p === '/painel/api/pedidos-recados') {
        return responde(res, 200, { pedidos: db.pedidos, recados: db.recados });
      }
      const corpoPainel = req.method === 'POST' ? await leCorpo(req) : {};
      if (p === '/painel/api/pedido-tocado') {
        const ped = db.pedidos.find((x) => x.id === corpoPainel.id);
        if (ped) { ped.tocado = !ped.tocado; salvar(); }
        return responde(res, 200, { ok: true, pedidos: db.pedidos });
      }
      if (p === '/painel/api/pedido-apagar') {
        db.pedidos = db.pedidos.filter((x) => x.id !== corpoPainel.id); salvar();
        return responde(res, 200, { ok: true, pedidos: db.pedidos });
      }
      if (p === '/painel/api/recado-apagar') {
        db.recados = db.recados.filter((x) => x.id !== corpoPainel.id); salvar();
        return responde(res, 200, { ok: true, recados: db.recados });
      }
      return responde(res, 404, { erro: 'Rota não encontrada.' });
    }
    // Fábrica do Alex: conta + progresso em /api/fabrica/
    if (p.startsWith('/api/fabrica/')) return await tratarFabrica(req, res, url, leCorpo);
    if (p === '/painel' || p.startsWith('/painel/')) return await painel.tratar(req, res, url);
    // Página pública do app (link de instalação + QR), editada no painel
    if (p === '/app' || p.startsWith('/app/')) return await painel.tratarApp(req, res, url);
    if ((req.method === 'GET' || req.method === 'HEAD') && p === '/radio.mp3') {
      // Endereço bonito no domínio do Alex: só redireciona para o
      // stream MP3 do servidor dele, sem transcodificar nem gastar
      // banda do site. O player do navegador segue o redirect.
      res.writeHead(302, { Location: STREAM_URL, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (!p.startsWith('/api/') && !p.startsWith('/videos-celular/') && !p.startsWith('/apps-ingles/')) return serveEstatico(req, res, p);

    if (req.method === 'GET' && p === '/api/site') { buscaFutebol(); return responde(res, 200, estadoPublico()); }
    if (req.method === 'GET' && p === '/api/top10-video') {
      const i = parseInt(url.searchParams.get('i') || '-1', 10);
      const item = (db.top10 || [])[i];
      if (!item) return responde(res, 404, { erro: 'Música não encontrada.' });
      const id = item.video || await buscaVideoYoutube(item.titulo + ' ' + item.artista);
      return responde(res, 200, { ok: !!id, video: id, titulo: item.titulo });
    }
    if (req.method === 'GET' && p === '/api/agora') return responde(res, 200, await buscaAgora());
    if (req.method === 'GET' && p === '/api/saude') return responde(res, 200, { ok: true });

    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/videos-celular/')) {
      const nome = path.basename(decodeURIComponent(p));
      const arquivo = path.join(DATA_DIR, 'videos', nome);
      if (!/^[\w-]+\.(mp4|webm|mov|m4v)$/i.test(nome) || !fs.existsSync(arquivo)) { res.writeHead(404); return res.end('Vídeo não encontrado'); }
      const tam = fs.statSync(arquivo).size;
      const tipo = nome.endsWith('.webm') ? 'video/webm' : nome.endsWith('.mov') ? 'video/quicktime' : 'video/mp4';
      const faixa = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (faixa) {
        let ini = faixa[1] ? parseInt(faixa[1], 10) : 0;
        let fim = faixa[2] ? parseInt(faixa[2], 10) : tam - 1;
        if (isNaN(ini) || ini < 0 || ini >= tam) { res.writeHead(416, { 'Content-Range': 'bytes */' + tam }); return res.end(); }
        fim = Math.min(fim, tam - 1);
        res.writeHead(206, { 'Content-Type': tipo, 'Content-Length': fim - ini + 1, 'Content-Range': `bytes ${ini}-${fim}/${tam}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400' });
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(arquivo, { start: ini, end: fim }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': tipo, 'Content-Length': tam, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400' });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(arquivo).pipe(res);
    }
    if (req.method === 'POST' && p === '/api/area/video-celular') {
      if (!sessaoOk(req)) return responde(res, 401, { erro: 'Entre na sua área primeiro.' });
      const tipo = String(req.headers['content-type'] || '');
      const ext = tipo.includes('webm') ? '.webm' : tipo.includes('quicktime') ? '.mov' : tipo.includes('mp4') || tipo.includes('m4v') ? '.mp4' : '';
      if (!ext) return responde(res, 400, { erro: 'Escolha um vídeo do celular (MP4, MOV ou WEBM).' });
      if (!Array.isArray(db.videosCelular)) db.videosCelular = [];
      if (db.videosCelular.length >= 50) return responde(res, 400, { erro: 'Limite de 50 vídeos do celular. Apague um para adicionar outro.' });
      const titulo = texto(url.searchParams.get('titulo'), 160) || 'Vídeo da rádio';
      const id = idNovo();
      const nome = id + ext;
      const pasta = path.join(DATA_DIR, 'videos');
      fs.mkdirSync(pasta, { recursive: true });
      const destino = path.join(pasta, nome);
      const saida = fs.createWriteStream(destino);
      let bytes = 0; let estourou = false;
      await new Promise((resolve) => {
        req.on('data', (c) => { bytes += c.length; if (bytes > 150 * 1024 * 1024 && !estourou) { estourou = true; req.unpipe(saida); saida.end(); req.destroy(); } });
        req.pipe(saida);
        // Só segue quando o arquivo terminou de gravar (a conversão lê ele).
        saida.on('finish', resolve); saida.on('error', resolve);
        req.on('error', () => { try { saida.end(); } catch {} });
      });
      if (estourou || !bytes) { try { fs.unlinkSync(destino); } catch {} return responde(res, 413, { erro: 'O vídeo ficou muito grande (máximo 150 MB). Tente um vídeo menor.' }); }
      // Converte para H.264 antes de entrar na lista (Roku não toca HEVC).
      // Se a conversão falhar, o vídeo original entra mesmo assim.
      const nomeFinal = await enfileirarConversao(() => converterVideoRoku(destino));
      db.videosCelular.unshift({ id, titulo, arquivo: nomeFinal || nome, quando: Date.now(), convertidoRoku: !!nomeFinal });
      salvar();
      return responde(res, 200, { ok: true, videosCelular: db.videosCelular, ...(nomeFinal ? {} : { aviso: 'Vídeo publicado, mas a conversão para a Roku falhou; ele pode não abrir na TV.' }) });
    }
    if (req.method === 'GET' && p.startsWith('/apps-ingles/')) {
      const nome = path.basename(decodeURIComponent(p));
      const arquivo = path.join(DATA_DIR, 'apps-ingles', nome);
      if (!/^[\w-]+\.apk$/i.test(nome) || !fs.existsSync(arquivo)) { res.writeHead(404); return res.end('Aplicativo não encontrado'); }
      const app = (db.appsIngles || []).find((a) => a.arquivoApk === nome);
      const baixarComo = String((app && app.apkNome) || nome).replace(/[^\w.-]+/g, '-');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': fs.statSync(arquivo).size,
        'Content-Disposition': 'attachment; filename="' + baixarComo + '"',
        'Cache-Control': 'no-store',
      });
      return fs.createReadStream(arquivo).pipe(res);
    }
    if (req.method === 'POST' && p === '/api/area/app-ingles-apk') {
      if (!sessaoOk(req)) return responde(res, 401, { erro: 'Entre na sua área primeiro.' });
      const app = (db.appsIngles || []).find((a) => a.id === url.searchParams.get('id'));
      if (!app) return responde(res, 404, { erro: 'Salve o aplicativo primeiro, depois envie o APK.' });
      const nomeOriginal = path.basename(texto(url.searchParams.get('nome'), 120));
      if (!/\.apk$/i.test(nomeOriginal)) return responde(res, 400, { erro: 'Escolha um arquivo APK (termina com .apk).' });
      const pasta = path.join(DATA_DIR, 'apps-ingles');
      fs.mkdirSync(pasta, { recursive: true });
      const nome = idNovo() + '.apk';
      const destino = path.join(pasta, nome);
      const saida = fs.createWriteStream(destino);
      let bytes = 0; let estourou = false;
      await new Promise((resolve) => {
        req.on('data', (c) => { bytes += c.length; if (bytes > 50 * 1024 * 1024) { estourou = true; req.destroy(); } });
        req.pipe(saida);
        saida.on('finish', resolve); saida.on('error', resolve); req.on('error', resolve); req.on('close', resolve);
      });
      if (estourou || !bytes) { try { fs.unlinkSync(destino); } catch {} return responde(res, 413, { erro: 'O APK ficou muito grande (máximo 50 MB).' }); }
      if (app.arquivoApk) { try { fs.unlinkSync(path.join(pasta, path.basename(app.arquivoApk))); } catch {} }
      app.arquivoApk = nome; app.apkNome = nomeOriginal; salvar();
      return responde(res, 200, { ok: true, appsIngles: db.appsIngles });
    }
    const corpo = req.method === 'POST' ? await leCorpo(req) : {};
    if (corpo.__grande) return responde(res, 413, { erro: 'A foto ficou muito grande. Tente uma foto menor.' });

    if (p === '/api/visita' || p === '/api/presenca') {
      const sid = texto(corpo.sid, 64) || 'anon';
      presenca.set(sid, Date.now());
      if (p === '/api/visita') {
        const ultimo = contados.get(sid) || 0;
        if (Date.now() - ultimo > 30 * 60 * 1000) { contados.set(sid, Date.now()); db.visitas++; salvar(); }
      }
      return responde(res, 200, { visitas: db.visitas, online: onlineAgora() });
    }

    if (p === '/api/pedido') {
      const nome = texto(corpo.nome, 60), pedido = texto(corpo.pedido, 200);
      if (!nome || !pedido) return responde(res, 400, { erro: 'Preencha seu nome e o cantor e a música.' });
      const origem = corpo.origem === 'telegram' ? 'telegram' : 'site';
      // Trava contra abuso e repetição: no site vale o IP; no Telegram
      // vale a pessoa (o bot chama daqui de um endereço só para todo
      // mundo). A chave é guardada só como resumo, nunca o número da
      // conversa. Aqui fica só a trava de tentativas (45s); quem barra
      // a mesma música por 1 hora e a mesma pessoa pedindo toda hora
      // (mesma música e mesma pessoa/nome só de novo depois de 1 hora) é o
      // painel, com registro guardado em arquivo no volume.
      const chaveBruta = origem === 'telegram' && corpo.chaveLimite
        ? 'telegram:' + texto(corpo.chaveLimite, 80)
        : 'site:' + String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      const chaveLimite = crypto.createHash('sha256').update(chaveBruta).digest('hex');
      const agoraPedido = Date.now();
      const recentes = pedidosLimite;
      const historico = (recentes.get(chaveLimite) || []).filter(t => agoraPedido - t < 60 * 60 * 1000);
      if (historico.length && agoraPedido - historico[historico.length - 1] < 45 * 1000)
        return responde(res, 429, { erro: 'Calma aí! Espera um pouquinho para pedir outra música.' });
      if (historico.length >= 12)
        return responde(res, 429, { erro: 'Você já pediu várias músicas nesta hora. Tenta de novo mais tarde.' });
      historico.push(agoraPedido); recentes.set(chaveLimite, historico);
      let resultado;
      try {
        resultado = await painel.pedirMusicaAutomatico(pedido, nome, chaveLimite);
      } catch (e) {
        resultado = { ok: false, encontrada: false, enfileirada: false,
          mensagem: 'Seu pedido ficou anotado pro Alex, mas a fila automática não respondeu agora. Tenta de novo em instantes.' };
        console.error('Pedido automático falhou:', e.message);
      }
      db.pedidos.unshift({ id: idNovo(), nome, pedido, origem,
        musicaEncontrada: resultado.musica || '', anuncio: resultado.anuncio || '', enfileirada: !!resultado.enfileirada,
        encontrada: !!resultado.encontrada, bloqueada: !!resultado.bloqueada,
        tocado: false, quando: Date.now() });
      db.pedidos = db.pedidos.slice(0, 300); salvar();
      return responde(res, 200, { ok: true, encontrada: !!resultado.encontrada,
        enfileirada: !!resultado.enfileirada, jaNaFila: !!resultado.jaNaFila,
        bloqueada: !!resultado.bloqueada, limitePessoa: !!resultado.limitePessoa,
        aguardarMinutos: resultado.aguardarMinutos || null,
        musica: resultado.musica || '', anuncio: resultado.anuncio || '', posicaoFila: resultado.posicaoFila || null,
        mensagem: resultado.mensagem });
    }
    if (p === '/api/recado') {
      const nome = texto(corpo.nome, 60), txt = texto(corpo.texto, 300);
      if (!nome || !txt) return responde(res, 400, { erro: 'Preencha seu nome e o recado.' });
      db.recados.unshift({ id: idNovo(), nome, texto: txt, quando: Date.now() });
      db.recados = db.recados.slice(0, 300); salvar();
      return responde(res, 200, { ok: true });
    }
    if (p === '/api/voto') {
      const opcao = texto(corpo.opcao, 60);
      if (!(db.config.enqueteOpcoes || []).includes(opcao)) return responde(res, 400, { erro: 'Opção inválida.' });
      db.votos[opcao] = (db.votos[opcao] || 0) + 1; salvar();
      return responde(res, 200, { ok: true, enquete: estadoPublico().enquete });
    }

    // ---------- Área do Alex ----------
    const codigoOk = (c) => {
      const esperado = process.env.AREA_CODIGO || '';
      const recebido = texto(c, 80);
      if (!esperado || !recebido || recebido.length !== esperado.length) return false;
      let dif = 0;
      for (let i = 0; i < esperado.length; i++) dif |= esperado.charCodeAt(i) ^ recebido.charCodeAt(i);
      return dif === 0;
    };

    if (p === '/api/area/estado') {
      return responde(res, 200, { temSenha: !!db.admin.pinHash });
    }
    if (p === '/api/area/criar-senha') {
      if (db.admin.pinHash) return responde(res, 400, { erro: 'A senha já foi criada. Use a tela de entrada.' });
      if (!codigoOk(corpo.codigo)) return responde(res, 403, { erro: 'Código de segurança incorreto. Peça o código ao Muse no chat.' });
      if (!pinValido(corpo.pin)) return responde(res, 400, { erro: 'A senha precisa ter 6 números.' });
      definePin(corpo.pin);
      return responde(res, 200, { ok: true, token: novaSessao() });
    }
    if (p === '/api/area/entrar') {
      if (!db.admin.pinHash) return responde(res, 400, { erro: 'Senha ainda não criada.' });
      if (Date.now() < db.admin.travadoAte) {
        const min = Math.ceil((db.admin.travadoAte - Date.now()) / 60000);
        return responde(res, 429, { erro: `Área travada por segurança. Tente de novo em ${min} min.` });
      }
      if (!conferePin(corpo.pin)) {
        db.admin.falhas = (db.admin.falhas || 0) + 1;
        if (db.admin.falhas >= 5) { db.admin.travadoAte = Date.now() + 15 * 60 * 1000; db.admin.falhas = 0; }
        salvar();
        return responde(res, 401, { erro: 'Senha incorreta.' });
      }
      db.admin.falhas = 0; salvar();
      return responde(res, 200, { ok: true, token: novaSessao() });
    }
    if (p === '/api/area/recuperar') {
      const email = texto(corpo.email, 120).toLowerCase();
      if (!email || email !== String(db.admin.emailRecuperacao || '').toLowerCase()) {
        return responde(res, 400, { erro: 'Esse e-mail não é o e-mail de recuperação cadastrado.' });
      }
      if (!codigoOk(corpo.codigo)) {
        return responde(res, 403, { erro: 'Para recuperar, peça o código de segurança ao Muse no chat. Só o e-mail não basta.' });
      }
      if (!pinValido(corpo.novoPin)) return responde(res, 400, { erro: 'A nova senha precisa ter 6 números.' });
      definePin(corpo.novoPin);
      sessoes.clear();
      return responde(res, 200, { ok: true, token: novaSessao() });
    }

    // daqui para baixo, só com sessão válida
    if (p.startsWith('/api/area/')) {
      if (!sessaoOk(req)) return responde(res, 401, { erro: 'Entre na sua área primeiro.' });

      if (p === '/api/area/dados') {
        return responde(res, 200, {
          config: db.config, videos: db.videos, noticias: db.noticias,
          pedidos: db.pedidos, recados: db.recados,
          anunciantes: db.anunciantes || [], ouvintes: db.ouvintes || [], videosSociais: db.videosSociais || [], videosCelular: db.videosCelular || [], appsDownload: db.appsDownload || [], appsIngles: db.appsIngles || [], fotosAlbum: db.fotosAlbum || [], top10: db.top10, grade: db.grade || [],
          enquete: estadoPublico().enquete, visitas: db.visitas, online: onlineAgora(),
          emailRecuperacao: db.admin.emailRecuperacao,
        });
      }
      if (p === '/api/area/config') {
        const c = db.config;
        for (const campo of ['aviso', 'slogan', 'locutor', 'locutorEstilo', 'locutorHorario', 'ouvinteMes', 'enquetePergunta']) {
          if (corpo[campo] != null) c[campo] = texto(corpo[campo], 200);
        }
        if (Array.isArray(corpo.enqueteOpcoes)) {
          const ops = corpo.enqueteOpcoes.map((o) => texto(o, 40)).filter(Boolean).slice(0, 6);
          if (ops.length >= 2) c.enqueteOpcoes = ops;
        }
        salvar();
        return responde(res, 200, { ok: true, config: c });
      }
      if (p === '/api/area/video') {
        const m = String(corpo.link || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/);
        const vid = m ? m[1] : (/^[\w-]{6,}$/.test(texto(corpo.link, 30)) ? texto(corpo.link, 30) : null);
        if (!vid) return responde(res, 400, { erro: 'Cole um link válido do YouTube.' });
        let titulo = texto(corpo.titulo, 160);
        if (!titulo) {
          const buscaTitulo = () => new Promise((resolve) => {
            const r = httpsGet('https://www.youtube.com/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + vid) + '&format=json',
              (txt) => { try { resolve(JSON.parse(txt).title || ''); } catch { resolve(''); } });
            r.on('error', () => resolve(''));
          });
          titulo = (await buscaTitulo()) || (await buscaTitulo()) || 'Vídeo do YouTube';
        }
        db.videos.unshift({ id: vid, titulo });
        db.videos = db.videos.slice(0, 24); salvar();
        return responde(res, 200, { ok: true, videos: db.videos });
      }
      if (p === '/api/area/video-apagar') {
        db.videos = db.videos.filter((v) => v.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, videos: db.videos });
      }
      if (p === '/api/area/noticia') {
        const titulo = texto(corpo.titulo, 160), txt = texto(corpo.texto, 1000);
        if (!titulo) return responde(res, 400, { erro: 'Escreva o título da notícia.' });
        db.noticias.unshift({ id: idNovo(), titulo, texto: txt, quando: Date.now() });
        db.noticias = db.noticias.slice(0, 50); salvar();
        return responde(res, 200, { ok: true, noticias: db.noticias });
      }
      if (p === '/api/area/noticia-apagar') {
        db.noticias = db.noticias.filter((n) => n.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, noticias: db.noticias });
      }
      if (p === '/api/area/app-download') {
        const nome = texto(corpo.nome, 60);
        const link = String(corpo.link || '').trim().slice(0, 500);
        if (!nome) return responde(res, 400, { erro: 'Escreva o nome do aplicativo (é o nome do botão).' });
        if (!/^(https?:\/\/|\/)/.test(link)) return responde(res, 400, { erro: 'Cole o link completo do aplicativo, começando com https://' });
        if (!Array.isArray(db.appsDownload)) db.appsDownload = [];
        if (db.appsDownload.length >= 20) return responde(res, 400, { erro: 'Limite de 20 aplicativos. Apague um para adicionar outro.' });
        db.appsDownload.push({ id: idNovo(), nome, link }); salvar();
        return responde(res, 200, { ok: true, appsDownload: db.appsDownload });
      }
      if (p === '/api/area/app-download-apagar') {
        db.appsDownload = (db.appsDownload || []).filter((a) => a.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, appsDownload: db.appsDownload });
      }
      if (p === '/api/area/app-ingles') {
        const nome = texto(corpo.nome, 80);
        if (!nome) return responde(res, 400, { erro: 'Escreva o nome do aplicativo.' });
        const imagem = imagemValida(corpo.imagem, false);
        if (imagem === null) return responde(res, 400, { erro: 'A foto/ícone não é válida. Tente outra foto ou cole o link da imagem.' });
        const linkSite = linkAppValido(corpo.linkSite);
        if (linkSite === null) return responde(res, 400, { erro: 'O link do site precisa começar com https://' });
        const apkLink = linkAppValido(corpo.apkLink);
        if (apkLink === null) return responde(res, 400, { erro: 'O link do APK precisa começar com https://' });
        if (!Array.isArray(db.appsIngles)) db.appsIngles = [];
        const existente = corpo.id ? db.appsIngles.find((a) => a.id === corpo.id) : null;
        if (corpo.id && !existente) return responde(res, 404, { erro: 'Aplicativo não encontrado.' });
        if (!existente && db.appsIngles.length >= 30) return responde(res, 400, { erro: 'Limite de 30 aplicativos de inglês. Apague um para adicionar outro.' });
        const dadosApp = {
          nome, descricao: texto(corpo.descricao, 300),
          imagem: imagem || (existente ? existente.imagem || '' : ''),
          linkSite, apkLink, visivel: corpo.visivel !== false,
        };
        if (existente) Object.assign(existente, dadosApp);
        else db.appsIngles.push({ id: idNovo(), arquivoApk: '', apkNome: '', ...dadosApp });
        salvar();
        const salvo = existente || db.appsIngles[db.appsIngles.length - 1];
        return responde(res, 200, { ok: true, id: salvo.id, appsIngles: db.appsIngles });
      }
      if (p === '/api/area/app-ingles-visivel') {
        const app = (db.appsIngles || []).find((a) => a.id === corpo.id);
        if (!app) return responde(res, 404, { erro: 'Aplicativo não encontrado.' });
        app.visivel = corpo.visivel !== false; salvar();
        return responde(res, 200, { ok: true, appsIngles: db.appsIngles });
      }
      if (p === '/api/area/app-ingles-apagar') {
        const alvo = (db.appsIngles || []).find((a) => a.id === corpo.id);
        if (alvo && alvo.arquivoApk) { try { fs.unlinkSync(path.join(DATA_DIR, 'apps-ingles', path.basename(alvo.arquivoApk))); } catch {} }
        db.appsIngles = (db.appsIngles || []).filter((a) => a.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, appsIngles: db.appsIngles });
      }
      if (p === '/api/area/anunciante') {
        const nome = texto(corpo.nome, 80);
        if (!nome) return responde(res, 400, { erro: 'Escreva o nome do anunciante.' });
        const imagem = imagemValida(corpo.imagem, true);
        if (!imagem) return responde(res, 400, { erro: 'Escolha a foto da propaganda (ou cole o link da imagem).' });
        const link = linkValido(corpo.link);
        if (link === null) return responde(res, 400, { erro: 'O link precisa começar com http:// ou https://.' });
        if (!Array.isArray(db.anunciantes)) db.anunciantes = [];
        if (db.anunciantes.length >= 30) return responde(res, 400, { erro: 'Limite de 30 anunciantes. Apague um para adicionar outro.' });
        db.anunciantes.push({ id: idNovo(), nome, imagem, link });
        salvar();
        return responde(res, 200, { ok: true, anunciantes: db.anunciantes });
      }
      if (p === '/api/area/anunciante-link') {
        const link = linkValido(corpo.link);
        if (link === null) return responde(res, 400, { erro: 'Cole o link do WhatsApp ou o número com DDD.' });
        const a = (db.anunciantes || []).find((x) => x.id === corpo.id);
        if (!a) return responde(res, 404, { erro: 'Anunciante não encontrado.' });
        a.link = link; salvar();
        return responde(res, 200, { ok: true, anunciantes: db.anunciantes });
      }
      if (p === '/api/area/anunciante-apagar') {
        db.anunciantes = (db.anunciantes || []).filter((a) => a.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, anunciantes: db.anunciantes });
      }
      if (p === '/api/area/ouvinte') {
        const nome = texto(corpo.nome, 80);
        if (!nome) return responde(res, 400, { erro: 'Escreva o nome do ouvinte.' });
        const cidade = texto(corpo.cidade, 80);
        const imagem = imagemValida(corpo.imagem, false);
        if (imagem === null) return responde(res, 400, { erro: 'A foto do ouvinte não é válida. Tente outra foto.' });
        if (!Array.isArray(db.ouvintes)) db.ouvintes = [];
    if (!Array.isArray(db.videosSociais)) db.videosSociais = [];
        if (db.ouvintes.length >= 60) return responde(res, 400, { erro: 'Limite de 60 ouvintes. Apague um para adicionar outro.' });
        db.ouvintes.push({ id: idNovo(), nome, cidade, imagem });
        salvar();
        return responde(res, 200, { ok: true, ouvintes: db.ouvintes });
      }
      if (p === '/api/area/ouvinte-apagar') {
        db.ouvintes = (db.ouvintes || []).filter((o) => o.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, ouvintes: db.ouvintes });
      }
      if (p === '/api/area/top10') {
        const itens = Array.isArray(corpo.itens) ? corpo.itens.slice(0, 10) : [];
        if (itens.length !== 10) return responde(res, 400, { erro: 'Preencha as 10 músicas do Top 10.' });
        const novo = itens.map((it, i) => ({
          titulo: texto(it.titulo, 120) || db.top10[i].titulo,
          artista: texto(it.artista, 120),
          video: youtubeId(it.link || it.video),
        }));
        db.top10 = novo; salvar();
        return responde(res, 200, { ok: true, top10: db.top10 });
      }
      if (p === '/api/area/locutor-nome') {
        const nome = texto(corpo.nome, 80);
        if (!nome) return responde(res, 400, { erro: 'Escreva o nome do locutor.' });
        db.config.locutor = nome;
        (db.grade || []).forEach((g) => { g.nome = nome; });
        salvar();
        return responde(res, 200, { ok: true, nome, grade: db.grade });
      }
      if (p === '/api/area/grade') {
        const itens = Array.isArray(corpo.itens) ? corpo.itens.slice(0, 24) : [];
        const hora = (v) => { const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/); if (!m) return ''; const h = +m[1], mi = +m[2]; return (h <= 23 && mi <= 59) ? String(h).padStart(2, '0') + ':' + m[2] : ''; };
        const limpa = itens.map((it) => ({ nome: texto(it.nome, 80), estilo: texto(it.estilo, 80), inicio: hora(it.inicio), fim: hora(it.fim), dias: Array.isArray(it.dias) ? [...new Set(it.dias.map(Number).filter((d) => d >= 0 && d <= 6))] : [0, 1, 2, 3, 4, 5, 6] })).filter((it) => it.nome && it.inicio && it.fim && it.inicio !== it.fim);
        if (!limpa.length) return responde(res, 400, { erro: 'Coloque pelo menos um locutor/programa com horário de início e fim.' });
        db.grade = limpa; salvar();
        return responde(res, 200, { ok: true, grade: db.grade });
      }
      if (p === '/api/area/foto-album') {
        const imagem = imagemValida(corpo.imagem, true);
        if (!imagem) return responde(res, 400, { erro: 'Escolha a foto do álbum (ou cole o link da imagem).' });
        if (!Array.isArray(db.fotosAlbum)) db.fotosAlbum = [];
        if (db.fotosAlbum.length >= 100) return responde(res, 400, { erro: 'Limite de 100 fotos novas no álbum. Apague uma para adicionar outra.' });
        db.fotosAlbum.unshift({ id: idNovo(), imagem });
        salvar();
        return responde(res, 200, { ok: true, fotosAlbum: db.fotosAlbum });
      }
      if (p === '/api/area/foto-album-apagar') {
        db.fotosAlbum = (db.fotosAlbum || []).filter((f) => f.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, fotosAlbum: db.fotosAlbum });
      }
      if (p === '/api/area/video-social') {
        const link = linkValido(corpo.link);
        if (!link) return responde(res, 400, { erro: 'Cole o link do vídeo do TikTok ou do Kwai.' });
        if (!/(tiktok\.com|kwai|kuaishou)/i.test(link)) return responde(res, 400, { erro: 'Esse link não parece do TikTok nem do Kwai.' });
        const titulo = texto(corpo.titulo, 160) || (/tiktok/i.test(link) ? 'Vídeo do TikTok' : 'Vídeo do Kwai');
        const { capa, embedId } = await buscaCapa(link);
        if (!Array.isArray(db.videosSociais)) db.videosSociais = [];
        db.videosSociais.unshift({ id: idNovo(), link, titulo, capa, embedId });
        db.videosSociais = db.videosSociais.slice(0, 24); salvar();
        return responde(res, 200, { ok: true, videosSociais: db.videosSociais });
      }
      if (p === '/api/area/video-celular-titulo') {
        const titulo = texto(corpo.titulo, 160);
        if (!titulo) return responde(res, 400, { erro: 'Escreva o novo título do vídeo.' });
        if (String(corpo.titulo || '').trim().length > 160) return responde(res, 400, { erro: 'O título pode ter no máximo 160 letras.' });
        const alvo = (db.videosCelular || []).find((v) => v.id === corpo.id);
        if (!alvo) return responde(res, 404, { erro: 'Vídeo não encontrado. Atualize a página e tente de novo.' });
        alvo.titulo = titulo; salvar();
        return responde(res, 200, { ok: true, videosCelular: db.videosCelular });
      }
      if (p === '/api/area/video-celular-logo') {
        // Logo do cliente sobreposta no vídeo de propaganda (site, PROPAGANDAS)
        const alvo = (db.videosCelular || []).find((v) => v.id === corpo.id);
        if (!alvo) return responde(res, 404, { erro: 'Vídeo não encontrado. Atualize a página e tente de novo.' });
        if (corpo.apagarLogo) { alvo.logoCliente = ''; }
        else if (corpo.imagem !== undefined && corpo.imagem !== '') {
          const imagem = imagemValida(corpo.imagem, false);
          if (!imagem) return responde(res, 400, { erro: 'Essa logo não é válida. Escolha uma imagem PNG ou JPG do cliente.' });
          alvo.logoCliente = imagem;
        }
        if (['sup-esq', 'sup-dir', 'inf-esq', 'inf-dir'].includes(corpo.posicao)) alvo.logoPosicao = corpo.posicao;
        const tam = parseInt(corpo.tamanho, 10);
        if (!isNaN(tam)) alvo.logoTamanho = Math.max(10, Math.min(50, tam));
        if (corpo.visivel !== undefined) alvo.logoVisivel = corpo.visivel !== false;
        if (alvo.logoCliente && alvo.logoVisivel === undefined) alvo.logoVisivel = true;
        salvar();
        return responde(res, 200, { ok: true, videosCelular: db.videosCelular });
      }
      if (p === '/api/area/video-celular-apagar') {
        const alvo = (db.videosCelular || []).find((v) => v.id === corpo.id);
        if (alvo) { try { fs.unlinkSync(path.join(DATA_DIR, 'videos', path.basename(alvo.arquivo))); } catch {} }
        db.videosCelular = (db.videosCelular || []).filter((v) => v.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, videosCelular: db.videosCelular });
      }
      if (p === '/api/area/video-social-apagar') {
        db.videosSociais = (db.videosSociais || []).filter((v) => v.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, videosSociais: db.videosSociais });
      }
      if (p === '/api/area/pedido-tocado') {
        const ped = db.pedidos.find((x) => x.id === corpo.id);
        if (ped) { ped.tocado = !ped.tocado; salvar(); }
        return responde(res, 200, { ok: true, pedidos: db.pedidos });
      }
      if (p === '/api/area/pedido-apagar') {
        db.pedidos = db.pedidos.filter((x) => x.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, pedidos: db.pedidos });
      }
      if (p === '/api/area/recado-apagar') {
        db.recados = db.recados.filter((x) => x.id !== corpo.id); salvar();
        return responde(res, 200, { ok: true, recados: db.recados });
      }
      if (p === '/api/area/enquete-zerar') {
        db.votos = {}; salvar();
        return responde(res, 200, { ok: true, enquete: estadoPublico().enquete });
      }
      if (p === '/api/area/trocar-senha') {
        if (!conferePin(corpo.atual)) return responde(res, 401, { erro: 'Senha atual incorreta.' });
        if (!pinValido(corpo.novoPin)) return responde(res, 400, { erro: 'A nova senha precisa ter 6 números.' });
        definePin(corpo.novoPin);
        return responde(res, 200, { ok: true });
      }
      if (p === '/api/area/trocar-email') {
        const email = texto(corpo.email, 120).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return responde(res, 400, { erro: 'E-mail inválido.' });
        db.admin.emailRecuperacao = email; salvar();
        return responde(res, 200, { ok: true, emailRecuperacao: email });
      }
      if (p === '/api/area/sair') {
        sessoes.delete((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
        return responde(res, 200, { ok: true });
      }
    }

    return responde(res, 404, { erro: 'Não encontrado.' });
  } catch (e) {
    console.error(e);
    return responde(res, 500, { erro: 'Erro no servidor.' });
  }
});

buscaFutebol(); // já busca as notícias de futebol ao ligar
converterVideosAntigos().catch((e) => console.error('Conversão de vídeos antigos:', e.message));

// Completa a capa dos vídeos sociais antigos que ficaram sem miniatura
(async () => {
  let mudou = false;
  for (const v of db.videosSociais || []) {
    if (!v.capa || !v.embedId) { const r = await buscaCapa(v.link); if (r.capa) { v.capa = r.capa; mudou = true; } if (r.embedId && !v.embedId) { v.embedId = r.embedId; mudou = true; } }
  }
  if (mudou) salvar();
})().catch(() => {});

servidor.listen(PORT, () => console.log(`Radiooliveira2015 no ar na porta ${PORT} (dados em ${DATA_DIR})`));
