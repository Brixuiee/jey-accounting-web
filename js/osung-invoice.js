'use strict';
// ======================================================
//  오성(OSUNG SPECIALTIES) 월간 인보이스 자동화
//  - 매월 5일 발행: 번호 자동 채번(TIP-YYNNN), 날짜·기한 자동 계산
//  - 원본 엑셀 양식과 동일한 레이아웃으로 PDF 생성
//  - 카카오톡 송부: 모바일은 공유시트(파일+메시지), PC는 PDF 저장 + 메시지 복사
//  - 대시보드 알림: 5일이 지났는데 이번 달 미발행/미송부 시 표시
//  - (선택) 매출송장(AR) + 분개 자동 등록
//  설정·발행이력은 DB.settings.osungInvoice 에 저장 → 클라우드 설정 동기화에 포함
// ======================================================

const OI_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

const OI_DEFAULTS = {
  issueDay: 5,
  numberPrefix: 'TIP-',
  issuerName: 'SUH JIN WEE',
  issuerAddress: 'B2-3A-10, Solaris Dutamas, No. 1, Jalan Dutamas 1,\n50480 Kuala Lumpur, Malaysia',
  issuerContact: 'Tel: +6019-273-8056 , jnco.suh@gmail.com',
  clientName: 'OSUNG SPECIALTIES Co., Ltd.',
  clientAddress: '6F, Sajo BLDG, 424 Yeongdong-daero, Gangnam-gu, Seoul, Korea\nZipcode 06174',
  clientTelEmail: '+82-2-556-1221 / saekao@o-sung.net',
  clientContact: 'Mr. Oh Se-Kyung / Department Manager',
  description: 'Market Status Report Service  (SEA & Malaysia)\nfor Feedstock, LLDPE & Stretch Film',
  quantityLabel: 'Quantity\n(weekly)',
  quantity: 'Weekly Report',
  currency: 'MYR',
  amount: 6000,
  settlementCurrency: 'USD',
  paymentDays: 3,
  bankName: 'CIMB Bank Berhad',
  bankAddress: '(15 Jalan Solaris, Mont’ Kiara, 50480 Kuala Lumpur, Malaysia)',
  bankAccount: 'FCA account no: 800 002 436 640  (SWIFT : CIBBMYKL)',
  signature: '',            // data URL (PNG) — 설정에서 업로드
  signatureW: 0,            // 서명 이미지의 표시 크기(px) — 업로드 시 원본 비율로 계산해 저장
  signatureH: 0,            // (0이면 아직 계산 전 → 다음 렌더링 때 자동 보정)
  registerAR: false,        // 발행 시 매출송장(AR)+분개 등록 기본값
  kakaoMessage:
    '안녕하세요 부장님,\n' +
    '{period} Market Status Report Service 인보이스를 송부드립니다.\n\n' +
    '- Invoice No: {number}\n' +
    '- Invoice Date: {date}\n' +
    '- Amount: {currency} {amount} (Settlement: {settlement})\n' +
    '- Payment: {dueDate}까지 ({days}일 이내)\n\n' +
    '확인 부탁드립니다. 감사합니다.',
  // 발행 이력: [{ym, number, date, dueDate, amount, currency, issuedAt, sentAt, invoiceId}]
  // 2026-10 (TIP-26007) 는 엑셀로 이미 발행·송부된 건 → 번호 이어받기용 시드
  history: [
    {ym:'2026-10', number:'TIP-26007', date:'2026-10-05', dueDate:'2026-10-08',
     amount:6000, currency:'MYR', issuedAt:'2026-10-05', sentAt:'2026-10-05', invoiceId:null, legacy:true},
  ],
};

// ── Config / history helpers ──────────────────────────
function oiCfg() {
  if (!DB.settings.osungInvoice) {
    DB.settings.osungInvoice = JSON.parse(JSON.stringify(OI_DEFAULTS));
  } else {
    // 새 필드가 추가돼도 기존 값 유지
    for (const k of Object.keys(OI_DEFAULTS)) {
      if (DB.settings.osungInvoice[k] === undefined) {
        DB.settings.osungInvoice[k] = JSON.parse(JSON.stringify(OI_DEFAULTS[k]));
      }
    }
  }
  const cfg = DB.settings.osungInvoice;
  // 기존에 업로드된 서명인데 크기 계산 전이면(구버전 데이터) 한 번만 백그라운드로 측정해 보정
  if (cfg.signature && !cfg.signatureW) oiMeasureSignature(cfg);
  return cfg;
}

const OI_SIG_MAX_W = 110, OI_SIG_MAX_H = 78;  // 서명란(170×130)에 안전하게 들어가는 최대 표시 크기

function oiFitBox(nw, nh, maxW, maxH) {
  const r = Math.min(maxW / nw, maxH / nh, 1) || 1;
  return { w: Math.max(1, Math.round(nw * r)), h: Math.max(1, Math.round(nh * r)) };
}

let oiMeasuring = false;
function oiMeasureSignature(cfg, onDone) {
  if (oiMeasuring) return;
  oiMeasuring = true;
  const img = new Image();
  img.onload = () => {
    const { w, h } = oiFitBox(img.naturalWidth || 1, img.naturalHeight || 1, OI_SIG_MAX_W, OI_SIG_MAX_H);
    cfg.signatureW = w; cfg.signatureH = h;
    saveDB();
    oiMeasuring = false;
    if (typeof onDone === 'function') onDone();
    else if (document.getElementById('osung-invoice-body')) renderOsungInvoice();
  };
  img.onerror = () => { oiMeasuring = false; };
  img.src = cfg.signature;
}

function oiEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
const oiBr = s => oiEsc(s).replace(/\n/g, '<br>');

// 계좌번호 / SWIFT 코드만 굵게+밑줄 (원본 인보이스 서식과 동일)
function oiBoldAccount(raw) {
  const m = String(raw ?? '').match(/^(.*?:\s*)([\d][\d\s-]*\d|\d)(\s*\(SWIFT\s*:\s*)([A-Za-z0-9]+)(\)?.*)$/i);
  if (!m) return oiEsc(raw);
  return oiEsc(m[1]) + '<u><b>' + oiEsc(m[2].trim()) + '</b></u>' + oiEsc(m[3]) + '<u><b>' + oiEsc(m[4]) + '</b></u>' + oiEsc(m[5]);
}

function oiFmtDate(iso) {                 // 2026-11-05 → 5 Nov 2026
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${OI_MONTHS[m-1]} ${y}`;
}
function oiPeriodLabel(ym) {              // 2026-11 → Nov 2026
  const [y, m] = ym.split('-').map(Number);
  return `${OI_MONTHS[m-1]} ${y}`;
}
function oiAddDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return fmtLocalDate(new Date(y, m-1, d + n));
}
function oiIssueDate(ym) {
  const cfg = oiCfg();
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${ym}-${String(Math.min(Number(cfg.issueDay)||5, last)).padStart(2,'0')}`;
}
function oiRecord(ym) { return oiCfg().history.find(h => h.ym === ym) || null; }

// TIP-YYNNN: 같은 연도(YY) 내 최대 일련번호 + 1, 연도 바뀌면 001부터
function oiNextNumber(ym) {
  const cfg = oiCfg();
  const yy = ym.slice(2, 4);
  const prefix = cfg.numberPrefix || 'TIP-';
  let max = 0;
  for (const h of cfg.history) {
    const m = String(h.number||'').match(/(\d{2})(\d{3,})$/);
    if (m && m[1] === yy) max = Math.max(max, Number(m[2]));
  }
  return `${prefix}${yy}${String(max + 1).padStart(3, '0')}`;
}

// 선택한 월의 인보이스 데이터 (이미 발행된 달이면 그 번호·날짜를 그대로 사용)
// 미발행 월의 발행일을 기본(매월 N일) 대신 직접 지정한 값 (화면에서만 유지, 발행 시 이력에 저장)
const oiDateOverride = {};

function oiBuild(ym) {
  const cfg = oiCfg();
  const rec = oiRecord(ym);
  const date = rec ? rec.date : (oiDateOverride[ym] || oiIssueDate(ym));
  const days = Number(cfg.paymentDays) || 0;
  return {
    ym,
    number: rec ? rec.number : oiNextNumber(ym),
    date,
    dueDate: oiAddDays(date, days),
    amount: rec && !rec.legacy && rec.amount != null ? Number(rec.amount) : Number(cfg.amount) || 0,
    currency: cfg.currency || 'MYR',
    issued: !!rec,
    sentAt: rec ? rec.sentAt : null,
  };
}

function oiFileName(inv) {
  const [y, m, d] = inv.date.split('-').map(Number);
  return `${inv.number.replace(/-/g, '_')}_${d}_${OI_MONTHS[m-1]}_${y}.pdf`;
}

function oiKakaoText(inv) {
  const cfg = oiCfg();
  const vars = {
    period: oiPeriodLabel(inv.ym),
    number: inv.number,
    date: oiFmtDate(inv.date),
    dueDate: oiFmtDate(inv.dueDate),
    days: String(cfg.paymentDays),
    currency: inv.currency,
    amount: fmtN(inv.amount),
    settlement: cfg.settlementCurrency || inv.currency,
    client: cfg.clientName,
  };
  return String(cfg.kakaoMessage || '').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}

// ── Invoice document (A4 794×1123 px) ─────────────────
function oiDocHTML(inv) {
  const c = oiCfg();
  const amt = fmtN(inv.amount);
  const cell = 'border:1px solid #000;';
  return `
<div class="oi-doc" style="width:794px;height:1123px;box-sizing:border-box;padding:70px 84px 0 84px;background:#fff;color:#000;font-family:Calibri,Carlito,'Segoe UI',Arial,sans-serif;font-size:12px;line-height:1.35;position:relative">
  <div style="text-align:center;margin-top:40px">
    <img src="./img/osung-invoice-title.png" alt="INVOICE" style="height:20px">
  </div>
  <div style="border-top:6px double #000;margin-top:14px"></div>

  <div style="display:flex;justify-content:space-between;margin-top:42px;font-weight:700;font-size:11.5px">
    <div><span style="display:inline-block;width:110px">Invoice Date:</span>${oiEsc(oiFmtDate(inv.date))}</div>
    <div><span style="display:inline-block;width:88px">Invoice No:</span>${oiEsc(inv.number)}&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</div>
  </div>

  <div style="margin-top:44px">
    <div style="font-size:20px;font-weight:700">${oiEsc(c.issuerName)}</div>
    <div style="font-size:11px;margin-top:2px">${oiBr(c.issuerAddress)}<br>${oiEsc(c.issuerContact)}</div>
  </div>

  <div style="margin-top:62px;font-size:11px">
    <div style="font-weight:700;margin-bottom:12px">Bill To:</div>
    <table style="border-collapse:collapse;width:100%;font-size:11px">
      <tr><td style="width:120px;font-weight:700;vertical-align:top;padding-top:4px">Client</td>
          <td style="background:#d9d9d9;font-size:19px;font-weight:700;padding:2px 6px">${oiEsc(c.clientName)}</td></tr>
      <tr><td style="font-weight:700;vertical-align:top">Address</td>
          <td style="background:#d9d9d9;padding:2px 6px 4px">${oiBr(c.clientAddress)}</td></tr>
      <tr><td style="font-weight:700;padding-top:4px">Tel &amp; Email address</td><td style="padding:4px 6px 0">${oiEsc(c.clientTelEmail)}</td></tr>
      <tr><td style="font-weight:700">Contact</td><td style="padding:0 6px">${oiEsc(c.clientContact)}</td></tr>
    </table>
  </div>

  <table style="border-collapse:collapse;width:100%;margin-top:40px;font-size:11.5px">
    <colgroup><col style="width:132px"><col style="width:232px"><col><col style="width:120px"></colgroup>
    <tr style="height:50px;font-weight:700;text-align:center">
      <td colspan="2" style="${cell}">Description</td>
      <td style="${cell}">${oiBr(c.quantityLabel)}</td>
      <td style="${cell}">Amount<div style="font-size:8px">(${oiEsc(inv.currency)})</div></td>
    </tr>
    <tr style="height:76px">
      <td colspan="2" style="${cell}text-align:center;font-weight:700">${oiBr(c.description)}</td>
      <td style="${cell}text-align:center;font-weight:700">${oiEsc(c.quantity)}</td>
      <td style="${cell}text-align:right;padding-right:6px">${amt}</td>
    </tr>
    <tr style="height:18px"><td style="border-left:1px solid #000"></td><td colspan="3" style="border-left:1px solid #000;border-right:1px solid #000;border-bottom:3px double #000"></td></tr>
    <tr style="height:44px">
      <td style="border-left:1px solid #000;border-bottom:1px solid #000"></td>
      <td style="background:#d9d9d9;border-left:1px solid #000;border-bottom:1px solid #000;text-align:center;font-weight:700;font-size:14px">* Refer to<br>'Remarks' below</td>
      <td style="background:#d9d9d9;border-bottom:1px solid #000;text-align:center;font-weight:700;font-size:15px">Total Amount (${oiEsc(inv.currency)})</td>
      <td style="background:#d9d9d9;border-right:1px solid #000;border-bottom:1px solid #000;text-align:right;font-weight:700;font-size:15px;padding-right:2px">${amt}</td>
    </tr>
    <tr>
      <td style="${cell}text-align:center;font-weight:700">Payment</td>
      <td colspan="3" style="${cell}padding:1px 4px">Within ${oiEsc(c.paymentDays)} days from date of Invoice</td>
    </tr>
    <tr style="height:66px">
      <td style="${cell}text-align:center;font-weight:700">Bank</td>
      <td colspan="3" style="${cell}padding:2px 4px;line-height:1.7">
        <b>${oiEsc(c.bankName)}</b><br>${oiEsc(c.bankAddress)}<br>&nbsp;${oiBoldAccount(c.bankAccount)}
      </td>
    </tr>
    <tr style="height:72px">
      <td style="${cell}text-align:center;font-weight:700">* Remarks</td>
      <td colspan="3" style="${cell}vertical-align:top;padding:2px 4px;font-weight:700;line-height:1.6">
        * Total Amount: ${oiEsc(inv.currency)} ${amt}<br>* Settlement Currency: ${oiEsc(c.settlementCurrency)}
      </td>
    </tr>
  </table>

  <div style="position:absolute;left:84px;top:${1123-200}px;width:170px;height:130px">
    ${(() => {
      if (!c.signature) return '';
      // html2canvas는 absolute+bottom / max-width 조합의 이미지 크기를 캡처 시점에
      // 잘못 계산해 위아래가 잘려 보이는 경우가 있어, 업로드 시 미리 계산해 둔
      // 실제 표시 크기(w,h)로 top/left를 고정값(px)으로 직접 지정한다.
      const w = c.signatureW || 42, h = c.signatureH || 78;
      const lineTopY = 130 - 16;           // 서명선(아래 밑줄)의 y 좌표 (컨테이너 기준)
      const top = Math.max(0, lineTopY - 8 - h);
      const left = Math.max(0, Math.round((170 - w) / 2));
      return `<img src="${oiEsc(c.signature)}" width="${w}" height="${h}" style="position:absolute;left:${left}px;top:${top}px;width:${w}px;height:${h}px">`;
    })()}
    <div style="position:absolute;left:0;right:0;bottom:16px;border-top:1px solid #4f81bd"></div>
    <div style="position:absolute;left:0;bottom:0;font-size:11px;font-weight:700">AUTHORIZED SIGNATURE</div>
  </div>
</div>`;
}

// ── Section render ────────────────────────────────────
let oiSelectedYm = null;

function oiDefaultYm() {
  // 이번 달이 미발행이면 이번 달, 아니면 다음 달
  const ym = nowMonth();
  return oiRecord(ym) ? oiShiftYm(ym, 1) : ym;
}
function oiShiftYm(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}

function renderOsungInvoice() {
  const el = document.getElementById('osung-invoice-body');
  if (!el) return;
  const cfg = oiCfg();
  if (!oiSelectedYm) oiSelectedYm = oiDefaultYm();
  const inv = oiBuild(oiSelectedYm);
  const status = !inv.issued
    ? '<span class="oi-badge" style="background:#fef3c7;color:#92400e">미발행</span>'
    : inv.sentAt
      ? `<span class="oi-badge" style="background:#dcfce7;color:#166534">송부완료 ${oiEsc(inv.sentAt)}</span>`
      : '<span class="oi-badge" style="background:#dbeafe;color:#1e40af">발행됨 · 미송부</span>';

  el.innerHTML = `
  <div class="oi-layout">
    <div>
      <div class="card">
        <h3>① 발행 월 선택</h3>
        <div style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin-top:.5rem">
          <button class="btn btn-sm btn-outline" onclick="oiSelectMonth(-1)">◀</button>
          <input type="month" class="input" style="width:150px" value="${inv.ym}" onchange="oiSelectedYm=this.value||oiSelectedYm;renderOsungInvoice()">
          <button class="btn btn-sm btn-outline" onclick="oiSelectMonth(1)">▶</button>
          ${status}
        </div>
        <table class="table" style="margin-top:.75rem;font-size:.82rem">
          <tr><td>Invoice No</td><td><strong>${oiEsc(inv.number)}</strong></td></tr>
          <tr><td>Invoice Date</td><td>
            ${inv.issued ? oiEsc(oiFmtDate(inv.date))
              : `<input type="date" class="input" style="width:150px" value="${inv.date}" onchange="oiSetDate(this.value)">`}
          </td></tr>
          <tr><td>결제기한</td><td>${oiEsc(oiFmtDate(inv.dueDate))} (${cfg.paymentDays}일)</td></tr>
          <tr><td>금액</td><td>
            ${inv.issued ? `<strong>${oiEsc(inv.currency)} ${fmtN(inv.amount)}</strong>`
              : `<input type="number" id="oi-amount" class="input" step="0.01" style="width:140px;text-align:right" value="${inv.amount}" oninput="oiPreviewAmount(this.value)"> ${oiEsc(inv.currency)}`}
          </td></tr>
        </table>
        ${inv.issued ? '' : `
        <label style="display:flex;gap:.4rem;align-items:center;font-size:.8rem;margin-top:.6rem">
          <input type="checkbox" id="oi-register-ar" ${cfg.registerAR ? 'checked' : ''}>
          매출송장(AR) + 분개도 자동 등록
        </label>`}
      </div>

      <div class="card">
        <h3>② 발행 · 카톡 송부</h3>
        <div style="display:flex;flex-direction:column;gap:.5rem;margin-top:.5rem">
          <button class="btn btn-primary" onclick="oiSendKakao()">💬 카카오톡으로 보내기 (PDF + 메시지)</button>
          <button class="btn btn-outline" onclick="oiDownloadPDF()">📄 PDF 다운로드</button>
          <button class="btn btn-outline" onclick="oiCopyMessage()">📋 카톡 메시지 복사</button>
          ${inv.issued && !inv.sentAt ? `<button class="btn btn-outline" onclick="oiMarkSent()">✅ 송부 완료로 표시</button>` : ''}
          ${inv.issued && !oiRecord(inv.ym).legacy ? `<button class="btn btn-sm btn-danger" onclick="oiCancel()">발행 취소</button>` : ''}
        </div>
        <p style="font-size:.74rem;color:var(--text-muted);margin-top:.6rem;line-height:1.6">
          • 휴대폰: 공유창에서 <b>카카오톡 → 오성 대화방</b> 선택 (메시지는 클립보드에 복사되어 붙여넣기 가능)<br>
          • PC: PDF가 저장되고 메시지가 복사됩니다 → 카톡 대화방에 파일을 끌어놓고 <b>Ctrl+V</b><br>
          • PDF 생성/다운로드 시 자동으로 '발행' 처리되어 다음 달 번호가 이어집니다.
        </p>
      </div>

      <div class="card">
        <h3>카톡 메시지 미리보기</h3>
        <pre id="oi-msg-preview" style="white-space:pre-wrap;font-family:inherit;font-size:.8rem;background:#fef9c3;border-radius:8px;padding:.7rem;margin-top:.5rem">${oiEsc(oiKakaoText(inv))}</pre>
      </div>

      <div class="card">
        <h3>발행 이력</h3>
        <table class="table" style="font-size:.8rem">
          <thead><tr><th>월</th><th>No.</th><th class="num">금액</th><th>송부</th></tr></thead>
          <tbody>${[...cfg.history].sort((a,b)=>b.ym.localeCompare(a.ym)).map(h=>`
            <tr style="cursor:pointer" onclick="oiSelectedYm='${oiEsc(h.ym)}';renderOsungInvoice()">
              <td>${oiEsc(h.ym)}</td><td>${oiEsc(h.number)}</td>
              <td class="num">${fmtN(h.amount)}</td>
              <td>${h.sentAt ? '✅ '+oiEsc(h.sentAt) : '—'}</td>
            </tr>`).join('') || '<tr><td colspan="4" class="empty-msg">없음</td></tr>'}</tbody>
        </table>
      </div>

      <button class="btn btn-outline" style="width:100%" onclick="oiOpenSettings()">⚙️ 인보이스 양식 / 메시지 설정</button>
    </div>

    <div class="oi-preview-wrap card" style="padding:.75rem">
      <div id="oi-preview-scale">${oiDocHTML(inv)}</div>
    </div>
  </div>`;
  oiFitPreview();
}

function oiFitPreview() {
  const wrap = document.querySelector('.oi-preview-wrap');
  const inner = document.getElementById('oi-preview-scale');
  if (!wrap || !inner) return;
  const w = wrap.clientWidth - 24;
  const s = Math.min(1, w / 794);
  inner.style.transform = `scale(${s})`;
  inner.style.transformOrigin = 'top left';
  inner.style.width = '794px';
  wrap.style.height = (1123 * s + 24) + 'px';
}
window.addEventListener('resize', () => {
  if (document.getElementById('section-osung-invoice')?.classList.contains('active')) oiFitPreview();
});

function oiSetDate(v) {
  const ym = oiSelectedYm;
  if (!v) delete oiDateOverride[ym];
  else if (v.slice(0, 7) !== ym) { alert('선택한 발행 월 안의 날짜를 지정하세요.'); }
  else oiDateOverride[ym] = v;
  const amtEl = document.getElementById('oi-amount');
  const amt = amtEl ? amtEl.value : null;
  renderOsungInvoice();
  if (amt != null && document.getElementById('oi-amount')) { document.getElementById('oi-amount').value = amt; oiPreviewAmount(); }
}

function oiSelectMonth(n) { oiSelectedYm = oiShiftYm(oiSelectedYm || nowMonth(), n); renderOsungInvoice(); }

function oiCurrentInvoice() {
  const inv = oiBuild(oiSelectedYm || oiDefaultYm());
  const amtEl = document.getElementById('oi-amount');
  if (!inv.issued && amtEl) inv.amount = Number(amtEl.value) || 0;
  return inv;
}

function oiPreviewAmount() {
  const inv = oiCurrentInvoice();
  const inner = document.getElementById('oi-preview-scale');
  if (inner) inner.innerHTML = oiDocHTML(inv);
  const msg = document.getElementById('oi-msg-preview');
  if (msg) msg.textContent = oiKakaoText(inv);
}

// ── Issue (기록 + 선택적 AR 등록) ─────────────────────
function oiIssue(inv) {
  const cfg = oiCfg();
  let rec = oiRecord(inv.ym);
  if (rec) return rec;
  if (!(inv.amount > 0)) { alert('금액을 입력하세요.'); return null; }
  rec = {
    ym: inv.ym, number: inv.number, date: inv.date, dueDate: inv.dueDate,
    amount: inv.amount, currency: inv.currency,
    issuedAt: today(), sentAt: null, invoiceId: null,
  };
  const regAR = document.getElementById('oi-register-ar')?.checked;
  if (regAR) {
    const arInv = oiRegisterAR(rec);
    if (arInv) rec.invoiceId = arInv.id;
  }
  cfg.registerAR = !!regAR;
  cfg.history.push(rec);
  saveDB();
  return rec;
}

function oiRegisterAR(rec) {
  if (rec.currency !== 'MYR' &&
      !confirm(`장부는 MYR 기준입니다. ${rec.currency} 금액을 그대로 매출송장에 등록할까요?`)) return null;
  const cfg = oiCfg();
  let cust = DB.customers.find(c => /osung/i.test(c.name || '') || c.code === 'OSUNG');
  if (!cust) {
    cust = {
      id: uid(), code: 'OSUNG', name: cfg.clientName, regNo: '',
      contact: cfg.clientContact, phone: (cfg.clientTelEmail.split('/')[0] || '').trim(),
      email: (cfg.clientTelEmail.split('/')[1] || '').trim(),
      creditLimit: 0, terms: Number(cfg.paymentDays) || 3,
      address: cfg.clientAddress.replace(/\n/g, ', '),
    };
    DB.customers.push(cust);
  }
  if (DB.invoices.some(i => i.number === rec.number)) {
    alert(`매출송장 ${rec.number} 이(가) 이미 있어 AR 등록은 건너뜁니다.`);
    return null;
  }
  const desc = `${cfg.description.replace(/\s*\n\s*/g, ' ')} — ${oiPeriodLabel(rec.ym)}`;
  const inv = {
    id: uid(), number: rec.number, date: rec.date, dueDate: rec.dueDate,
    customerId: cust.id, ref: 'Osung monthly', notes: `Settlement: ${cfg.settlementCurrency}`,
    lines: [{desc, qty: 1, unitPrice: rec.amount, sstPct: 0, amount: rec.amount, sstAmt: 0}],
    subtotal: rec.amount, sstTotal: 0, total: rec.amount, paid: 0,
  };
  DB.invoices.push(inv);
  postInvoiceJournal(inv);
  return inv;
}

function oiCancel() {
  const rec = oiRecord(oiSelectedYm);
  if (!rec) return;
  const arInv = rec.invoiceId ? DB.invoices.find(i => i.id === rec.invoiceId) : null;
  if (arInv && (arInv.paid || 0) > 0) return alert('입금 처리된 매출송장이 있어 취소할 수 없습니다.');
  if (!confirm(`${rec.number} 발행을 취소할까요?${arInv ? '\n연결된 매출송장·분개도 삭제됩니다.' : ''}`)) return;
  if (arInv) {
    if (arInv.journalEntryId) DB.entries = DB.entries.filter(e => e.id !== arInv.journalEntryId);
    DB.invoices = DB.invoices.filter(i => i.id !== arInv.id);
  }
  const cfg = oiCfg();
  cfg.history = cfg.history.filter(h => h !== rec);
  saveDB();
  renderOsungInvoice();
  oiUpdateReminder();
}

function oiMarkSent(ym) {
  const rec = oiRecord(ym || oiSelectedYm);
  if (!rec) return;
  rec.sentAt = today();
  saveDB();
  renderOsungInvoice();
  oiUpdateReminder();
}

// ── PDF ───────────────────────────────────────────────
// 첫 PDF 생성 시에만 로드 (cdnjs 실패 시 jsdelivr 로 재시도)
const OI_LIBS = [
  ['html2canvas', ['https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
                   'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js']],
  ['jspdf',       ['https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
                   'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js']],
];
function oiLoadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('스크립트 로드 실패: ' + src));
    document.head.appendChild(s);
  });
}
async function oiEnsureLibs() {
  for (const [g, srcs] of OI_LIBS) {
    let lastErr;
    for (const src of srcs) {
      if (window[g]) break;
      try { await oiLoadScript(src); } catch (e) { lastErr = e; }
    }
    if (!window[g]) throw lastErr || new Error(g + ' 로드 실패 (인터넷 연결 확인)');
  }
}

async function oiMakePdf(inv) {
  await oiEnsureLibs();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;background:#fff';
  host.innerHTML = oiDocHTML(inv);
  document.body.appendChild(host);
  try {
    const imgs = [...host.querySelectorAll('img')];
    await Promise.all(imgs.map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    const canvas = await window.html2canvas(host.firstElementChild, {scale: 2, backgroundColor: '#ffffff', useCORS: true});
    const pdf = new window.jspdf.jsPDF({orientation: 'portrait', unit: 'mm', format: 'a4'});
    pdf.setProperties({title: `Invoice ${inv.number}`, author: oiCfg().issuerName});
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 210, 297);
    return new File([pdf.output('blob')], oiFileName(inv), {type: 'application/pdf'});
  } finally {
    host.remove();
  }
}

function oiDownloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function oiCopyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove(); return ok;
  }
}

async function oiWithBusy(label, fn) {
  const btns = document.querySelectorAll('#osung-invoice-body button');
  btns.forEach(b => b.disabled = true);
  const toast = document.createElement('div');
  toast.textContent = label;
  toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1a3c5e;color:#fff;padding:.6rem 1rem;border-radius:8px;z-index:2000;font-size:.85rem';
  document.body.appendChild(toast);
  try { return await fn(); }
  catch (e) { console.error(e); alert('오류: ' + e.message); }
  finally { toast.remove(); btns.forEach(b => b.disabled = false); }
}

async function oiDownloadPDF() {
  const inv = oiCurrentInvoice();
  await oiWithBusy('PDF 생성 중…', async () => {
    const file = await oiMakePdf(inv);
    if (!oiIssue(inv)) return;
    oiDownloadFile(file);
    renderOsungInvoice(); oiUpdateReminder();
  });
}

async function oiCopyMessage() {
  const ok = await oiCopyText(oiKakaoText(oiCurrentInvoice()));
  alert(ok ? '카톡 메시지가 복사되었습니다.' : '복사에 실패했습니다. 미리보기에서 직접 복사하세요.');
}

async function oiSendKakao() {
  const inv = oiCurrentInvoice();
  const text = oiKakaoText(inv);
  await oiWithBusy('PDF 생성 중…', async () => {
    const file = await oiMakePdf(inv);
    if (!oiIssue(inv)) return;
    await oiCopyText(text);
    const canShareFile = navigator.canShare && navigator.canShare({files: [file]});
    if (canShareFile) {
      try {
        await navigator.share({files: [file], title: `Invoice ${inv.number}`, text});
        oiMarkSent(inv.ym);
        return;
      } catch (e) {
        if (e.name === 'AbortError') { renderOsungInvoice(); oiUpdateReminder(); return; }
        console.warn('share failed, falling back to download:', e);
      }
    }
    // PC / 공유 미지원: 파일 저장 + 메시지 복사 후 안내
    oiDownloadFile(file);
    renderOsungInvoice(); oiUpdateReminder();
    setTimeout(() => {
      if (confirm(`${file.name} 저장 + 카톡 메시지 복사 완료.\n\n카카오톡 오성 대화방에 PDF를 끌어놓고 Ctrl+V 로 메시지를 붙여넣으세요.\n\n송부를 마쳤으면 [확인]을 눌러 '송부 완료'로 표시합니다.`)) {
        oiMarkSent(inv.ym);
      }
    }, 300);
  });
}

// ── Settings modal ────────────────────────────────────
const OI_FIELDS = [
  ['issueDay', '매월 발행일 (일)', 'number'],
  ['numberPrefix', '번호 접두어 (TIP- → TIP-26008)', 'text'],
  ['issuerName', '발행인', 'text'],
  ['issuerAddress', '발행인 주소', 'textarea'],
  ['issuerContact', '발행인 연락처', 'text'],
  ['clientName', 'Client', 'text'],
  ['clientAddress', 'Client 주소', 'textarea'],
  ['clientTelEmail', 'Tel & Email', 'text'],
  ['clientContact', 'Contact', 'text'],
  ['description', 'Description', 'textarea'],
  ['quantityLabel', 'Quantity 헤더', 'textarea'],
  ['quantity', 'Quantity', 'text'],
  ['currency', '청구 통화', 'text'],
  ['amount', '기본 금액', 'number'],
  ['settlementCurrency', '결제(Settlement) 통화', 'text'],
  ['paymentDays', '결제기한 (일)', 'number'],
  ['bankName', 'Bank', 'text'],
  ['bankAddress', 'Bank 주소', 'text'],
  ['bankAccount', '계좌 / SWIFT', 'text'],
  ['kakaoMessage', '카톡 메시지 ({period} {number} {date} {dueDate} {days} {currency} {amount} {settlement} {client})', 'textarea'],
];

function oiOpenSettings() {
  const cfg = oiCfg();
  const body = document.getElementById('oi-settings-body');
  body.innerHTML = OI_FIELDS.map(([k, label, type]) => `
    <div class="form-group">
      <label>${oiEsc(label)}</label>
      ${type === 'textarea'
        ? `<textarea id="oi-f-${k}" class="input" rows="${k === 'kakaoMessage' ? 9 : 2}" style="width:100%">${oiEsc(cfg[k])}</textarea>`
        : `<input id="oi-f-${k}" type="${type}" class="input" style="width:100%" value="${oiEsc(cfg[k])}">`}
    </div>`).join('') + `
    <div class="form-group">
      <label>서명 이미지 (PNG, 투명 배경 권장)</label>
      <div style="display:flex;gap:.75rem;align-items:center">
        <div id="oi-sig-preview" style="width:90px;height:90px;border:1px dashed var(--border);display:flex;align-items:center;justify-content:center;background:#fff">
          ${cfg.signature ? `<img src="${oiEsc(cfg.signature)}" style="max-width:86px;max-height:86px">` : '<span style="font-size:.7rem;color:#94a3b8">없음</span>'}
        </div>
        <input type="file" accept="image/*" onchange="oiLoadSignature(this)">
        <button class="btn btn-sm btn-outline" onclick="oiPendingSig='';oiPendingSigW=0;oiPendingSigH=0;document.getElementById('oi-sig-preview').innerHTML='<span style=&quot;font-size:.7rem;color:#94a3b8&quot;>없음</span>'">삭제</button>
      </div>
    </div>`;
  oiPendingSig = cfg.signature;
  oiPendingSigW = cfg.signatureW; oiPendingSigH = cfg.signatureH;
  document.getElementById('modal-osung-settings').style.display = 'flex';
}

let oiPendingSig = '';
let oiPendingSigW = 0, oiPendingSigH = 0;
function oiLoadSignature(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  if (f.size > 500 * 1024) return alert('500KB 이하 이미지를 사용하세요.');
  const r = new FileReader();
  r.onload = () => {
    oiPendingSig = r.result;
    oiPendingSigW = 0; oiPendingSigH = 0;   // 새 이미지 → 아래에서 다시 계산
    document.getElementById('oi-sig-preview').innerHTML = `<img src="${oiEsc(r.result)}" style="max-width:86px;max-height:86px">`;
    // 미리 크기를 계산해 저장해 두면, 인보이스 문서에서 top/left를 고정값으로
    // 그려 html2canvas가 위아래를 잘못 잘라내는 문제를 피할 수 있다.
    const img = new Image();
    img.onload = () => {
      const { w, h } = oiFitBox(img.naturalWidth || 1, img.naturalHeight || 1, OI_SIG_MAX_W, OI_SIG_MAX_H);
      oiPendingSigW = w; oiPendingSigH = h;
    };
    img.src = r.result;
  };
  r.readAsDataURL(f);
}

function oiSaveSettings() {
  const cfg = oiCfg();
  for (const [k, , type] of OI_FIELDS) {
    const el = document.getElementById(`oi-f-${k}`);
    if (!el) continue;
    cfg[k] = type === 'number' ? Number(el.value) || 0 : el.value;
  }
  cfg.issueDay = Math.min(28, Math.max(1, Math.round(cfg.issueDay) || 5));
  cfg.signature = oiPendingSig || '';
  cfg.signatureW = oiPendingSig ? (oiPendingSigW || 0) : 0;
  cfg.signatureH = oiPendingSig ? (oiPendingSigH || 0) : 0;
  saveDB();
  closeModal('modal-osung-settings');
  renderOsungInvoice();
  oiUpdateReminder();
}

// ── Reminder (대시보드 배너 + 메뉴 배지) ──────────────
function oiReminderState() {
  const ym = nowMonth();
  const due = oiIssueDate(ym);
  const rec = oiRecord(ym);
  if (today() < due) return null;
  if (!rec) return {ym, kind: 'issue', text: `${oiPeriodLabel(ym)} 오성 인보이스 발행일(${oiFmtDate(due)})입니다 — 아직 발행되지 않았습니다.`};
  if (!rec.sentAt) return {ym, kind: 'send', text: `${rec.number} 발행됨 — 카톡 송부가 완료되지 않았습니다.`};
  return null;
}

function oiUpdateReminder() {
  const st = oiReminderState();
  const badge = document.getElementById('oi-nav-badge');
  if (badge) badge.style.display = st ? 'inline-block' : 'none';
  const box = document.getElementById('dash-osung-reminder');
  if (box) {
    box.innerHTML = st ? `
      <div class="card" style="display:flex;gap:.75rem;align-items:center;justify-content:space-between;flex-wrap:wrap;background:#fff7ed;border-left:4px solid #ea580c">
        <div style="font-size:.85rem;color:#9a3412">📨 ${oiEsc(st.text)}</div>
        <button class="btn btn-primary btn-sm" onclick="oiSelectedYm='${st.ym}';showSection('osung-invoice')">인보이스 열기</button>
      </div>` : '';
  }
}
