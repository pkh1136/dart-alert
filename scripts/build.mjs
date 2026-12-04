// GitHub Actions에서 실행: DART에서 최근 공시와 상장사 목록을 받아 _site/ 에 정적 파일로 만든다.
// 필요: 환경변수 DART_API_KEY (저장소 Secret)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '_site');
const DART = 'https://opendart.fss.or.kr/api';
const DAYS = 14; // 오늘 포함 최근 14일 (페이지에서 1/3/7/14일 중 고를 수 있게)
const KEY = process.env.DART_API_KEY;

if (!KEY) {
  console.error('DART_API_KEY Secret이 없습니다. 저장소 Settings → Secrets and variables → Actions 에서 등록하세요.');
  process.exit(1);
}

// 한국 시간 기준 날짜 (Actions 서버는 UTC)
function kstYmd(offsetDays = 0) {
  const d = new Date(Date.now() + 9 * 3600e3 - offsetDays * 86400e3);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function unzipFirstFile(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip 형식이 아닙니다');
  const cd = buf.readUInt32LE(eocd + 16);
  const method = buf.readUInt16LE(cd + 10);
  const size = buf.readUInt32LE(cd + 20);
  const local = buf.readUInt32LE(cd + 42);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + size);
  return method === 8 ? zlib.inflateRawSync(data) : data;
}

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      return await res.json();
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

// 회사 목록 파일(약 3.6MB)은 해외(Actions 서버)에서 받는 데 3분 넘게 걸린다.
// 그래서 actions/cache 에 저장해 두고 1주일에 한 번만 새로 받는다.
const CORP_CACHE = path.join(ROOT, '.cache', 'corps.json');
const CORP_MAX_AGE = 7 * 86400e3;

async function getCorps() {
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(CORP_CACHE, 'utf8')); } catch { /* 없음 */ }
  if (cached && Date.now() - cached.fetched_at < CORP_MAX_AGE) {
    console.log('회사 목록: 캐시 사용');
    return cached.corps;
  }
  try {
    const corps = await downloadCorps();
    fs.mkdirSync(path.dirname(CORP_CACHE), { recursive: true });
    fs.writeFileSync(CORP_CACHE, JSON.stringify({ fetched_at: Date.now(), corps }));
    console.log('회사 목록: 새로 받음');
    return corps;
  } catch (err) {
    if (!cached) throw err;
    console.warn('회사 목록을 새로 받지 못해 이전 캐시를 씁니다:', err.message);
    return cached.corps;
  }
}

async function downloadCorps() {
  const res = await fetch(`${DART}/corpCode.xml?crtfc_key=${KEY}`, { signal: AbortSignal.timeout(420000) });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('회사 목록 오류: ' + buf.toString('utf8').slice(0, 300));
  const xml = unzipFirstFile(buf).toString('utf8');
  const pick = (b, t) => (b.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1]?.trim() || '';
  const corps = [];
  for (const m of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
    const stock = pick(m[1], 'stock_code');
    if (stock) corps.push([pick(m[1], 'corp_code'), pick(m[1], 'corp_name'), stock]); // 상장사만
  }
  return corps;
}

async function buildDisclosures() {
  const bgn = kstYmd(DAYS - 1);
  const end = kstYmd(0);
  const items = [];
  for (let page = 1, total = 1; page <= total && page <= 200; page++) {
    const q = new URLSearchParams({ crtfc_key: KEY, bgn_de: bgn, end_de: end, page_no: String(page), page_count: '100' });
    const json = await getJson(`${DART}/list.json?${q}`);
    if (json.status === '013') break;
    if (json.status !== '000') throw new Error(`공시 목록 오류 ${json.status}: ${json.message}`);
    total = json.total_page;
    for (const d of json.list) {
      items.push([d.rcept_no, d.corp_code, d.corp_name, d.report_nm.trim(), d.flr_nm, d.rm || '', d.corp_cls]);
    }
  }
  return { bgn, end, items };
}

const [corps, disc] = await Promise.all([getCorps(), buildDisclosures()]);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of ['index.html', 'style.css', 'app.js']) fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
fs.writeFileSync(path.join(OUT, 'corps.json'), JSON.stringify(corps));
fs.writeFileSync(path.join(OUT, 'disclosures.json'), JSON.stringify({
  generated_at: new Date().toISOString(),
  from: disc.bgn,
  to: disc.end,
  fields: ['rcept_no', 'corp_code', 'corp_name', 'report_nm', 'flr_nm', 'rm', 'corp_cls'],
  items: disc.items,
}));
console.log(`상장사 ${corps.length}개, 공시 ${disc.items.length}건 (${disc.bgn}~${disc.end})`);
