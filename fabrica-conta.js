// Fábrica do Alex — conta simples + sincronização de progresso.
// Nome de usuário + senha (scrypt com sal, nunca em texto puro).
// Token de sessão aleatório guardado só como resumo SHA-256.
// Dados em DATA_DIR/fabrica-contas.json (volume), fora do db.json público.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ARQUIVO = path.join(DATA_DIR, 'fabrica-contas.json');
const TOKEN_MS = 180 * 24 * 3600 * 1000;

let contas = {};
try {
  if (fs.existsSync(ARQUIVO)) contas = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8')) || {};
} catch (e) { console.error('Fábrica: erro ao ler contas:', e.message); contas = {}; }

let salvarTimer = null;
function salvarContas() {
  clearTimeout(salvarTimer);
  salvarTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = ARQUIVO + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(contas));
      fs.renameSync(tmp, ARQUIVO);
    } catch (e) { console.error('Fábrica: erro ao salvar contas:', e.message); }
  }, 100);
}

const falhas = new Map(); // ip+nome -> [timestamps]
function muitasFalhas(chave) {
  const agora = Date.now();
  const lista = (falhas.get(chave) || []).filter((t) => agora - t < 10 * 60 * 1000);
  falhas.set(chave, lista);
  return lista.length >= 10;
}
function registraFalha(chave) {
  const lista = falhas.get(chave) || [];
  lista.push(Date.now());
  falhas.set(chave, lista);
}

function nomeValido(nome) { return /^[a-z0-9_]{3,20}$/.test(nome); }
function normalizaNome(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
function hashSenha(senha, sal) { return crypto.scryptSync(String(senha), sal, 64).toString('hex'); }
function resumoToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

function novoToken(conta) {
  const token = crypto.randomBytes(32).toString('hex');
  conta.tokens = (conta.tokens || []).filter((t) => t.expira > Date.now()).slice(-4);
  conta.tokens.push({ resumo: resumoToken(token), expira: Date.now() + TOKEN_MS });
  salvarContas();
  return token;
}
function contaDoToken(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const resumo = resumoToken(token);
  for (const nome of Object.keys(contas)) {
    const conta = contas[nome];
    if ((conta.tokens || []).some((t) => t.resumo === resumo && t.expira > Date.now())) {
      return { nome, conta };
    }
  }
  return null;
}

function respondeFabrica(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(obj));
}

function progressoValido(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  if (typeof p.money !== 'number' || !isFinite(p.money) || p.money < 0) return false;
  try { return JSON.stringify(p).length <= 200000; } catch { return false; }
}

function scoreProgresso(p) {
  if (!p) return [-1, -1, -1, -1, -1, -1];
  const soma = (o) => o && typeof o === 'object'
    ? Object.values(o).reduce((a, v) => a + (Number(v) || 0), 0) : 0;
  const owned = p.owned && typeof p.owned === 'object'
    ? Object.values(p.owned).filter(Boolean).length : 0;
  return [Number(p.totalEarned) || 0,
    (Number(p.sold) || 0) + (Number(p.soldGold) || 0) + (Number(p.soldDiamond) || 0) + (Number(p.soldRuby) || 0),
    owned, soma(p.levels), soma(p.paid), Number(p.money) || 0];
}
function progressoMenor(a, b) { // a < b ?
  const sa = scoreProgresso(a), sb = scoreProgresso(b);
  for (let i = 0; i < sa.length; i++) { if (sa[i] !== sb[i]) return sa[i] < sb[i]; }
  return false;
}

// Retorna true se a rota era da Fábrica (já respondida).
async function tratarFabrica(req, res, url, leCorpo) {
  const p = url.pathname;
  if (!p.startsWith('/api/fabrica/')) return false;
  if (req.method === 'OPTIONS') { respondeFabrica(res, 204, {}); return true; }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

  if (req.method === 'POST' && (p === '/api/fabrica/criar' || p === '/api/fabrica/entrar')) {
    const corpo = await leCorpo(req);
    const nome = normalizaNome(corpo.nome);
    const senha = String(corpo.senha || '');
    if (!nomeValido(nome)) {
      respondeFabrica(res, 400, { erro: 'Nome de usuário: 3 a 20 letras minúsculas, números ou _.' });
      return true;
    }
    if (senha.length < 6 || senha.length > 72) {
      respondeFabrica(res, 400, { erro: 'Senha precisa ter pelo menos 6 caracteres.' });
      return true;
    }
    const chave = ip + '|' + nome;
    if (muitasFalhas(chave)) {
      respondeFabrica(res, 429, { erro: 'Muitas tentativas. Espera 10 minutos e tenta de novo.' });
      return true;
    }
    if (p === '/api/fabrica/criar') {
      if (contas[nome]) {
        respondeFabrica(res, 409, { erro: 'Esse nome já existe. Toca em Entrar, ou escolhe outro nome.' });
        return true;
      }
      const sal = crypto.randomBytes(16).toString('hex');
      contas[nome] = {
        sal, senhaHash: hashSenha(senha, sal), criadaEm: Date.now(),
        progresso: null, progressoEm: 0, versao: 0, tokens: [],
      };
      const token = novoToken(contas[nome]);
      respondeFabrica(res, 201, { ok: true, nome, token });
      return true;
    }
    const conta = contas[nome];
    let ok = false;
    if (conta) {
      const h = Buffer.from(hashSenha(senha, conta.sal), 'hex');
      const guardado = Buffer.from(conta.senhaHash, 'hex');
      ok = h.length === guardado.length && crypto.timingSafeEqual(h, guardado);
    }
    if (!ok) {
      registraFalha(chave);
      respondeFabrica(res, 401, { erro: 'Nome ou senha errados. Confere e tenta de novo.' });
      return true;
    }
    falhas.delete(chave);
    const token = novoToken(conta);
    respondeFabrica(res, 200, { ok: true, nome, token });
    return true;
  }

  if (p === '/api/fabrica/progresso' && (req.method === 'GET' || req.method === 'POST')) {
    const sessao = contaDoToken(req);
    if (!sessao) { respondeFabrica(res, 401, { erro: 'Entre na sua conta primeiro.' }); return true; }
    const { nome, conta } = sessao;
    if (req.method === 'GET') {
      respondeFabrica(res, 200, {
        ok: true, nome, progresso: conta.progresso || null,
        progressoEm: conta.progressoEm || 0, versao: conta.versao || 0,
      });
      return true;
    }
    const corpo = await leCorpo(req);
    if (!progressoValido(corpo.progresso)) {
      respondeFabrica(res, 400, { erro: 'Progresso inválido.' });
      return true;
    }
    // Trava de versão: aparelho atrasado não sobrescreve progresso mais novo
    // do outro aparelho (site x app com valores diferentes). Cliente refaz a fusão.
    if (typeof corpo.baseVersao === 'number' && corpo.baseVersao !== (conta.versao || 0)) {
      respondeFabrica(res, 409, {
        ok: false, erro: 'Progresso mais novo na conta. Sincronizando de novo…',
        nome, progresso: conta.progresso || null,
        progressoEm: conta.progressoEm || 0, versao: conta.versao || 0,
      });
      return true;
    }
    // Anti-rebaixamento DEFINITIVO: aparelho atrasado (app fase menor)
    // nunca sobrescreve progresso maior da conta (site fase maior),
    // mesmo com baseVersao batendo. Cliente refaz a fusão e iguala.
    if (conta.progresso && progressoMenor(corpo.progresso, conta.progresso)) {
      respondeFabrica(res, 409, {
        ok: false, erro: 'Progresso maior já está na conta. Sincronizando de novo…',
        nome, progresso: conta.progresso,
        progressoEm: conta.progressoEm || 0, versao: conta.versao || 0,
      });
      return true;
    }
    conta.progresso = corpo.progresso;
    conta.progressoEm = Date.now();
    conta.versao = (conta.versao || 0) + 1;
    salvarContas();
    respondeFabrica(res, 200, { ok: true, nome, versao: conta.versao, progressoEm: conta.progressoEm });
    return true;
  }

  respondeFabrica(res, 404, { erro: 'Rota não encontrada.' });
  return true;
}

module.exports = { tratarFabrica };
