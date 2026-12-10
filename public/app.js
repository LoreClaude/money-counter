// Код публичной страницы: берёт данные у сервера и рисует их.
//
// Безопасность: всё, что приходит от сервера (а значит, и сообщения донатеров),
// вставляется только через textContent. Браузер показывает это как текст,
// поэтому «<script>» в сообщении останется просто надписью (защита от XSS).

const REFRESH_MS = 5 * 60_000; // страховочный опрос раз в 5 минут; обычно данные приходят мгновенно

const rub = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0, // «49 ₽», а не «49,00 ₽»; копейки — только если они есть
  maximumFractionDigits: 2,
});
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Копейки → «1 234,50 ₽». */
const money = (kopecks) => rub.format(kopecks / 100);

/** «сегодня, 14:05» / «вчера, 09:12» / «28 нояб.» */
function when(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  if (sameDay(d, today)) return `сегодня, ${timeFmt.format(d)}`;
  if (sameDay(d, yesterday)) return `вчера, ${timeFmt.format(d)}`;
  return dateFmt.format(d);
}

/** «1 донат», «3 доната», «12 донатов». */
function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
}

/** Создаёт элемент с классом и ТЕКСТОМ (никогда не HTML). */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const $ = (id) => document.getElementById(id);

/** Кнопки «Подогреть»: ссылку задаёт владелец в DONATE_URL; если её нет — кнопок нет. */
function renderDonate(url) {
  for (const link of document.querySelectorAll('[data-donate]')) {
    if (url) link.href = url;
    link.hidden = !url;
  }
  for (const block of document.querySelectorAll('[data-donate-block]')) block.hidden = !url;
  donateUrl = url;
}

// ── Проверка доступности оплаты ────────────────────────
// CloudTips не пускает часть сетей (чаще всего VPN): страница оплаты открывается,
// но остаётся белой, потому что не отвечает её сервер данных. Узнать это можно
// только из браузера самого зрителя, поэтому при нажатии «Подогреть» мы параллельно
// стучимся на этот сервер. Ответ нам не важен — важно, ответил ли он вообще.
// Если за 6 секунд ответа нет, показываем подсказку. Ссылка открывается в любом случае.

const CLOUDTIPS_API = 'https://api.cloudtips.ru/';
const CHECK_TIMEOUT_MS = 6000;
let donateUrl = null;
let checking = false;

function isCloudTips(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'cloudtips.ru' || host.endsWith('.cloudtips.ru');
  } catch {
    return false;
  }
}

async function checkPayment() {
  if (checking || !donateUrl || !isCloudTips(donateUrl)) return;
  checking = true;
  try {
    // mode: 'no-cors' — содержимое ответа нам не отдадут, но запрос завершится,
    // если сервер ответил хоть чем-то. Ошибка или таймаут — сервер недоступен.
    await fetch(CLOUDTIPS_API, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    $('payHint').hidden = true;
  } catch {
    $('payHint').hidden = false;
  } finally {
    checking = false;
  }
}

document.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('[data-donate]')) checkPayment();
});
$('payHintClose').addEventListener('click', () => {
  $('payHint').hidden = true;
});

function renderSummary(summary) {
  const balance = $('balance');
  balance.textContent = money(summary.balance);
  balance.classList.toggle('balance--negative', summary.balance < 0);
  $('tag').textContent = summary.balance > 0 ? 'ЖИВЁМ!' : 'ЖИВЁМ?';
  $('donated').textContent = money(summary.donated + summary.toppedUp);
  $('spent').textContent = money(summary.spent);
  $('donationCount').textContent = String(summary.donationCount);
}

function renderLastDonation(donations) {
  const card = $('lastDonation');
  const last = donations[0];
  card.hidden = !last;
  if (!last) return;
  $('lastName').textContent = last.name;
  $('lastMeta').textContent = when(last.createdAt);
  $('lastMessage').textContent = last.message ?? '';
  $('lastAmount').textContent = `+${money(last.amount)}`;
}

function renderFeed(feed) {
  const list = $('feed');
  list.replaceChildren();
  if (feed.length === 0) {
    list.append(el('li', 'empty', 'Операций пока нет'));
    return;
  }
  for (const op of feed) {
    const isIn = op.kind !== 'expense';
    const item = el('li', `feed__item feed__item--${isIn ? 'donation' : 'expense'}`);
    const title =
      op.kind === 'donation'
        ? `${op.name}${op.message ? ` — ${op.message}` : ''}`
        : op.kind === 'topup'
          ? (op.message ?? 'Свои деньги')
          : (op.message ?? op.categoryLabel);
    const chip = { donation: 'донат', topup: 'свои', expense: op.categoryLabel }[op.kind];
    item.append(
      el('span', 'feed__title', title),
      el('span', 'feed__amount', `${isIn ? '+' : '−'}${money(op.amount)}`),
    );
    const meta = el('span', 'feed__meta');
    meta.append(
      el('span', isIn ? 'chip chip--in' : 'chip', chip),
      document.createTextNode(when(op.createdAt)),
    );
    item.append(meta);
    list.append(item);
  }
}

function renderLeaders(leaders) {
  const list = $('leaders');
  list.replaceChildren();
  if (leaders.length === 0) {
    list.append(el('li', 'empty', 'Станьте первым, кто поддержит канал'));
    return;
  }
  leaders.forEach((entry, i) => {
    const item = el('li', 'leaders__item');
    const who = el('span', 'leaders__name', entry.name);
    who.append(el('span', 'leaders__count', plural(entry.count, 'донат', 'доната', 'донатов')));
    item.append(el('span', 'leaders__place', String(i + 1)), who, el('span', 'leaders__total', money(entry.total)));
    list.append(item);
  });
}

function renderDonations(donations) {
  const body = $('donations');
  body.replaceChildren();
  if (donations.length === 0) {
    const row = el('tr');
    const cell = el('td', 'empty', 'Донатов пока нет');
    cell.colSpan = 4;
    row.append(cell);
    body.append(row);
    return;
  }
  for (const d of donations) {
    const row = el('tr');
    const message = d.message
      ? el('td', 'donations__message', d.message)
      : el('td', 'donations__message muted', d.message === null ? '—' : '');
    row.append(
      el('td', 'donations__name', d.name),
      message,
      el('td', 'num donations__amount', money(d.amount)),
      el('td', 'num donations__date', when(d.createdAt)),
    );
    body.append(row);
  }
}

async function refresh() {
  const status = $('updated');
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Сервер ответил ${res.status}`);
    const state = await res.json();
    renderSummary(state.summary);
    renderDonate(state.donateUrl);
    renderLastDonation(state.donations);
    renderFeed(state.feed);
    renderLeaders(state.leaderboard);
    renderDonations(state.donations);
    status.textContent = `обновлено ${timeFmt.format(new Date())}`;
    status.classList.remove('live--offline');
  } catch (err) {
    status.textContent = 'нет связи с сервером';
    status.classList.add('live--offline');
    console.error(err);
  }
}

// Мгновенные обновления: сервер присылает «данные изменились», и мы их перезапрашиваем.
// Если несколько событий пришли разом, перезапрашиваем один раз.
let pending;
function scheduleRefresh() {
  clearTimeout(pending);
  pending = setTimeout(refresh, 300);
}

const live = new EventSource('/api/live');
live.onmessage = scheduleRefresh;
live.onopen = scheduleRefresh; // после переподключения — догоняем пропущенное
live.onerror = () => {
  $('updated').textContent = 'переподключение…';
  $('updated').classList.add('live--offline');
};

refresh();
setInterval(refresh, REFRESH_MS); // страховка, если поток событий недоступен
