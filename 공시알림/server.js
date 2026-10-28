// DART 공시 알림 - 로컬 서버
// 브라우저는 DART OpenAPI를 직접 부를 수 없어서(CORS), 이 서버가 중간에서 대신 조회한다.
// 외부 패키지 없이 Node 18+ 만으로 동작한다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3939;
const CONFIG_FILE = path.join(ROOT, 'config.json');
const CORP_CACHE = path.join(ROOT, 'corpcodes.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DART = 'https://opendart.fss.or.kr/api';
const CORP_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 회사 목록은 1주일마다 새로 받기

const DART_ERRORS = {
  '010': '등록되지 않은 인증키입니다.',
  '011': '사용할 수 없는 인증키입니다.',
  '012': '접근할 수 없는 IP입니다.',
  '013': '조회된 데이터가 없습니다.',
  '020': '오늘 요청 한도(약 2만 건)를 넘었습니다. 확인 주기를 늘려 주세요.',
  '100': '요청 값이 잘못되었습니다.',
  '101': '부적절한 접근입니다.',
  '800': 'DART 시스템 점검 중입니다.',
  '900': 'DART에서 알 수 없는 오류가 났습니다.',
  '901': '인증키 보유자 정보 보관기간이 지나 키가 만료되었습니다.',
};

// ---------- 설정 (인증키) ----------
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}
function getKey() {
  return process.env.DART_API_KEY || loadConfig().apiKey || '';
}

// ---------- 회사 고유번호 목록 (corpCode.xml, zip으로 내려옴) ----------
function unzipFirstFile(buf) {
  // End of Central Directory 레코드를 뒤에서부터 찾는다
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip 형식이 아닙니다');
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cdOffset) !== 0x02014b50) throw new Error('zip 목록을 읽지 못했습니다');
  const method = buf.readUInt16LE(cdOffset + 10);
  const compSize = buf.readUInt32LE(cdOffset + 20);
  const localOffset = buf.readUInt32LE(cdOffset + 42);
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + compSize);
  if (method === 0) return data;
  if (method === 8) return zlib.inflateRawSync(data);
  throw new Error('지원하지 않는 압축 방식: ' + method);
}

function parseCorpXml(xml) {
  const out = [];
  const pick = (block, tag) => {
    const m = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
    return m ? m[1].trim() : '';
  };
  for (const m of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
    out.push({
      corp_code: pick(m[1], 'corp_code'),
      corp_name: pick(m[1], 'corp_name'),
      stock_code: pick(m[1], 'stock_code'),
    });
  }
  return out;
}

let corpList = null;
let corpLoading = null;

async function loadCorpList(key) {
  if (corpList) return corpList;
  try {
    const stat = fs.statSync(CORP_CACHE);
    if (Date.now() - stat.mtimeMs < CORP_CACHE_MAX_AGE) {
      corpList = JSON.parse(fs.readFileSync(CORP_CACHE, 'utf8'));
      return corpList;
    }
  } catch { /* 캐시 없음 */ }
  if (!corpLoading) {
    corpLoading = (async () => {
      const res = await fetch(`${DART}/corpCode.xml?crtfc_key=${encodeURIComponent(key)}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.readUInt32LE(0) !== 0x04034b50) {
        // zip 대신 오류 XML/JSON이 왔다
        const text = buf.toString('utf8');
        const status = (text.match(/<status>(\d+)<\/status>/) || text.match(/"status"\s*:\s*"(\d+)"/) || [])[1];
        throw new DartError(status, DART_ERRORS[status] || '회사 목록을 받지 못했습니다.');
      }
      const list = parseCorpXml(unzipFirstFile(buf).toString('utf8'));
      fs.writeFileSync(CORP_CACHE, JSON.stringify(list));
      corpList = list;
      console.log(`회사 목록 ${list.length.toLocaleString()}개를 받았습니다.`);
      return list;
    })().finally(() => { corpLoading = null; });
  }
  return corpLoading;
}

class DartError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function searchCorps(list, q) {
  const query = q.trim().toLowerCase().replace(/\s+/g, '');
  if (!query) return [];
  const scored = [];
  for (const c of list) {
    const name = c.corp_name.toLowerCase().replace(/\s+/g, '');
    let score = -1;
    if (c.stock_code && c.stock_code === query) score = 0;
    else if (name === query) score = 1;
    else if (name.startsWith(query)) score = 2;
    else if (name.includes(query)) score = 3;
    if (score < 0) continue;
    if (!c.stock_code) score += 10; // 상장사를 먼저 보여준다
    scored.push([score, c]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].corp_name.length - b[1].corp_name.length);
  return scored.slice(0, 20).map(([, c]) => c);
}

// ---------- 공시 목록 ----------
function ymd(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

async function fetchDisclosures(key, corpCode, days) {
  const end = new Date();
  const begin = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  const params = new URLSearchParams({
    crtfc_key: key,
    corp_code: corpCode,
    bgn_de: ymd(begin),
    end_de: ymd(end),
    page_count: '100',
  });
  const res = await fetch(`${DART}/list.json?${params}`);
  const json = await res.json();
  if (json.status === '013') return [];
  if (json.status !== '000') throw new DartError(json.status, DART_ERRORS[json.status] || json.message);
  return (json.list || []).map((d) => ({
    rcept_no: d.rcept_no,
    corp_name: d.corp_name,
    report_nm: d.report_nm.trim(),
    flr_nm: d.flr_nm,
    rcept_dt: d.rcept_dt,
    rm: d.rm,
  }));
}

// ---------- HTTP ----------
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/status') {
      return send(res, 200, { hasKey: Boolean(getKey()) });
    }

    if (url.pathname === '/api/key' && req.method === 'POST') {
      const { apiKey } = JSON.parse(await readBody(req) || '{}');
      const key = String(apiKey || '').trim();
      if (!/^[0-9a-f]{40}$/i.test(key)) return send(res, 400, { error: '인증키는 40자리 영문·숫자입니다.' });
      // 키가 실제로 동작하는지 가볍게 확인 (삼성전자 최근 1일)
      const check = await fetch(`${DART}/list.json?crtfc_key=${key}&corp_code=00126380&page_count=1`).then((r) => r.json());
      if (check.status !== '000' && check.status !== '013') {
        return send(res, 400, { error: DART_ERRORS[check.status] || check.message || '인증키를 확인하지 못했습니다.' });
      }
      fs.writeFileSync(CONFIG_FILE, JSON.stringify({ ...loadConfig(), apiKey: key }, null, 2));
      return send(res, 200, { ok: true });
    }

    const key = getKey();
    if (url.pathname.startsWith('/api/') && !key) return send(res, 401, { error: 'DART 인증키를 먼저 등록해 주세요.' });

    if (url.pathname === '/api/search') {
      const list = await loadCorpList(key);
      return send(res, 200, { results: searchCorps(list, url.searchParams.get('q') || '') });
    }

    if (url.pathname === '/api/disclosures') {
      const corp = url.searchParams.get('corp_code') || '';
      if (!/^\d{8}$/.test(corp)) return send(res, 400, { error: 'corp_code가 잘못되었습니다.' });
      const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90);
      return send(res, 200, { list: await fetchDisclosures(key, corp, days) });
    }

    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });

    // 정적 파일
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    }
    return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (err) {
    console.error(err);
    const status = err instanceof DartError ? 502 : 500;
    return send(res, status, { error: err.message || '서버 오류', dartStatus: err.status });
  }
});

export { unzipFirstFile, parseCorpXml, searchCorps };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`DART 공시 알림: http://localhost:${PORT}`);
    console.log('이 창을 닫으면 알림도 멈춥니다.');
  });
}
