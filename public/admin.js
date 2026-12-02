// Код страницы админки. Все данные вставляются через textContent (защита от XSS),
// все запросы идут на наш же сервер с cookie сессии.

const rub = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const dateTime = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const money = (kopecks) => rub.format(kopecks / 100);
const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

let toastTimer;
function toast(text) {
  const box = $('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.hidden = true), 3000);
}

/** Запрос к API. При 401 (сессия истекла) показываем форму входа. */
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== '/api/admin/login') showLogin();
  if (!res.ok) throw new Error(data.error ?? data.message ?? `Ошибка ${res.status}`);
  return data;
}

// ── Вход ───────────────────────────────────────────────

function showLogin(message = '') {
  $('adminView').hidden = true;
  $('logout').hidden = true;
  $('loginView').hidden = false;
  $('loginError').textContent = message;
  $('loginForm').password.focus();
}

// Когда что-то меняется (например, пришёл донат из CloudTips), таблица обновляется сама.
let live;
let liveTimer;
function listenForChanges() {
  if (live) return;
  live = new EventSource('/api/live');
  live.onmessage = () => {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      loadOperations().catch(() => {});
      loadProviders().catch(() => {});
    }, 300);
  };
}

async function showAdmin() {
  $('loginView').hidden = true;
  $('adminView').hidden = false;
  $('logout').hidden = false;
  listenForChanges();
  await Promise.all([loadCategories(), loadOperations(), loadOverlays(), loadProviders()]);
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('POST', '/api/admin/login', { password: form.password.value });
    form.reset();
    await showAdmin();
  } catch (err) {
    $('loginError').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  await api('POST', '/api/admin/logout').catch(() => {});
  showLogin();
});

// ── Форма новой операции ───────────────────────────────

const KIND_UI = {
  expense: { submit: 'Списать', messageLabel: 'Комментарий', placeholder: 'Шаурма' },
  donation: { submit: 'Добавить донат', messageLabel: 'Сообщение донатера', placeholder: 'Необязательно' },
  topup: { submit: 'Пополнить', messageLabel: 'Комментарий', placeholder: 'Например, зарплата за фриланс' },
};
let currentKind = 'expense';

function selectKind(kind) {
  currentKind = kind;
  for (const tab of document.querySelectorAll('.tab')) {
    tab.setAttribute('aria-selected', String(tab.dataset.kind === kind));
  }
  for (const field of document.querySelectorAll('[data-for]')) {
    field.hidden = field.dataset.for !== kind;
  }
  const ui = KIND_UI[kind];
  $('opSubmit').textContent = ui.submit;
  $('messageLabel').textContent = ui.messageLabel;
  $('message').placeholder = ui.placeholder;
  $('opForm').donor.required = kind === 'donation';
  $('opError').textContent = '';
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => selectKind(tab.dataset.kind));
}

async function loadCategories() {
  const categories = await api('GET', '/api/admin/categories');
  const select = $('category');
  select.replaceChildren();
  for (const [value, label] of Object.entries(categories)) {
    const option = el('option', null, label);
    option.value = value;
    select.append(option);
  }
}

$('opForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = { kind: currentKind, amount: form.amount.value, message: form.message.value };
  if (currentKind === 'expense') body.category = form.category.value;
  if (currentKind === 'donation') body.name = form.donor.value;

  $('opSubmit').disabled = true;
  try {
    const op = await api('POST', '/api/admin/operations', body);
    const sign = op.kind === 'expense' ? '−' : '+';
    toast(`${sign}${money(op.amount)} записано`);
    form.amount.value = '';
    form.message.value = '';
    form.donor.value = '';
    $('opError').textContent = '';
    form.amount.focus();
    await loadOperations();
  } catch (err) {
    $('opError').textContent = err.message;
  } finally {
    $('opSubmit').disabled = false;
  }
});

// ── Таблица операций ───────────────────────────────────

const KIND_LABEL = { donation: 'донат', topup: 'свои', expense: 'списание' };

async function loadOperations() {
  const { summary, operations } = await api('GET', '/api/admin/operations?limit=200');

  const balance = $('balance');
  balance.textContent = money(summary.balance);
  balance.classList.toggle('admin__balance--negative', summary.balance < 0);
  $('stats').textContent =
    `донаты ${money(summary.donated)} · свои ${money(summary.toppedUp)} · потрачено ${money(summary.spent)}`;

  const body = $('ops');
  body.replaceChildren();
  if (operations.length === 0) {
    const row = el('tr');
    const cell = el('td', 'empty', 'Операций пока нет');
    cell.colSpan = 5;
    row.append(cell);
    body.append(row);
    return;
  }

  for (const op of operations) {
    const row = el('tr');
    const isIn = op.kind !== 'expense';

    const what = el('td', 'donations__message');
    if (op.kind === 'donation') {
      what.append(el('strong', null, op.donorName ?? 'Аноним'));
      if (op.message) {
        what.append(document.createTextNode(' — '));
        what.append(el('span', op.hidden ? 'ops__hidden' : null, op.message));
      }
      if (op.hidden) what.append(el('span', 'ops__badge', 'скрыто'));
      if (op.filtered) what.append(el('span', 'ops__badge', 'фильтр'));
      if (op.source !== 'manual') what.append(el('span', 'ops__badge', op.source));
    } else {
      what.textContent = op.message ?? '—';
    }

    const actions = el('td', 'num');
    const box = el('div', 'ops__actions');
    if (op.kind === 'donation' && op.message) {
      const toggle = el('button', 'btn btn--ghost btn--small', op.hidden ? 'Показать' : 'Скрыть');
      toggle.type = 'button';
      toggle.addEventListener('click', () => setHidden(op, !op.hidden));
      box.append(toggle);
    }
    const remove = el('button', 'btn btn--ghost btn--small btn--danger', 'Удалить');
    remove.type = 'button';
    remove.addEventListener('click', () => removeOperation(op));
    box.append(remove);
    actions.append(box);

    row.append(
      el('td', 'donations__date', dateTime.format(new Date(op.createdAt))),
      el('td', null, op.kind === 'expense' ? (op.categoryLabel ?? KIND_LABEL.expense) : KIND_LABEL[op.kind]),
      what,
      el('td', `num donations__amount ${isIn ? 'ops__amount--in' : 'ops__amount--out'}`, `${isIn ? '+' : '−'}${money(op.amount)}`),
      actions,
    );
    body.append(row);
  }
}

async function setHidden(op, hidden) {
  try {
    await api('PATCH', `/api/admin/operations/${op.id}`, { hidden });
    toast(hidden ? 'Сообщение скрыто' : 'Сообщение снова видно');
    await loadOperations();
  } catch (err) {
    toast(err.message);
  }
}

async function removeOperation(op) {
  const sign = op.kind === 'expense' ? '−' : '+';
  if (!confirm(`Удалить операцию ${sign}${money(op.amount)}? Это нельзя отменить.`)) return;
  try {
    await api('DELETE', `/api/admin/operations/${op.id}`);
    toast('Операция удалена');
    await loadOperations();
  } catch (err) {
    toast(err.message);
  }
}

// ── Приём донатов ──────────────────────────────────────

const MODERATION_TEXT = {
  filter: 'Автофильтр: ссылки и мат в именах и сообщениях заменяются, остальное показывается сразу.',
  hold: 'Ручная модерация: сообщения со ссылками или матом скрыты, пока вы не нажмёте «Показать».',
  off: 'Автофильтр выключен: имена и сообщения показываются как есть.',
};

async function loadProviders() {
  const { cloudtips, moderation } = await api('GET', '/api/admin/providers');
  const line = $('cloudtipsStatus');
  line.replaceChildren();

  let dot = 'off';
  let text = 'CloudTips не подключён: задайте CLOUDTIPS_WIDGET на сервере. Донаты можно вносить вручную.';
  if (cloudtips?.enabled && cloudtips.connected) {
    dot = 'ok';
    text = 'CloudTips: подключено, донаты приходят автоматически';
  } else if (cloudtips?.enabled) {
    dot = 'bad';
    text = `CloudTips: нет связи, переподключаемся… ${cloudtips.lastError ? `(${cloudtips.lastError})` : ''}`;
  }
  line.append(el('span', `status-dot status-dot--${dot}`), document.createTextNode(text));
  if (cloudtips?.lastEventAt) {
    line.append(el('span', 'card__hint', ` · последнее уведомление ${dateTime.format(new Date(cloudtips.lastEventAt))}`));
  }
  $('moderationStatus').textContent = MODERATION_TEXT[moderation] ?? '';

  const unparsed = $('unparsed');
  unparsed.replaceChildren();
  unparsed.hidden = !cloudtips?.unparsed?.length;
  for (const item of cloudtips?.unparsed ?? []) {
    unparsed.append(
      el('li', null, `Не распознан, внесите вручную: «${item.title}» (${dateTime.format(new Date(item.at))})`),
    );
  }
}

// ── Оверлеи для OBS ────────────────────────────────────

const OVERLAYS = [
  { name: 'Баланс', size: 'источник «Браузер», 700 × 220', path: '/overlay/counter' },
  { name: 'Алерты: донаты и списания', size: 'источник «Браузер», 1920 × 1080', path: '/overlay/alerts' },
  { name: 'Алерты: только донаты', size: 'источник «Браузер», 1920 × 1080', path: '/overlay/alerts', extra: '&expenses=0' },
];

async function loadOverlays() {
  const { token, fromEnv, connected } = await api('GET', '/api/admin/overlay');
  $('overlayConnected').textContent = String(connected);
  $('rotateToken').hidden = fromEnv;

  const list = $('overlays');
  list.replaceChildren();
  for (const overlay of OVERLAYS) {
    const url = `${location.origin}${overlay.path}?token=${encodeURIComponent(token)}${overlay.extra ?? ''}`;
    const item = el('li', 'overlays__item');
    const title = el('span', 'overlays__name', overlay.name);
    title.append(el('span', 'overlays__size', overlay.size));

    const copy = el('button', 'btn btn--small', 'Копировать ссылку');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        toast('Ссылка скопирована');
      } catch {
        prompt('Скопируйте ссылку вручную:', url);
      }
    });
    const open = el('a', 'btn btn--ghost btn--small', 'Открыть');
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';

    const buttons = el('span', 'overlays__buttons');
    buttons.append(copy, open);
    item.append(title, buttons);
    list.append(item);
  }
}

async function testAlert(kind) {
  try {
    const { delivered } = await api('POST', '/api/admin/overlay/test', { kind });
    toast(delivered > 0 ? `Тестовый алерт отправлен (оверлеев: ${delivered})` : 'Ни один оверлей сейчас не подключён');
  } catch (err) {
    toast(err.message);
  }
}

$('testDonation').addEventListener('click', () => testAlert('donation'));
$('testExpense').addEventListener('click', () => testAlert('expense'));
$('rotateToken').addEventListener('click', async () => {
  if (!confirm('Сменить токен? Старые ссылки в OBS перестанут работать, их нужно будет вставить заново.')) return;
  try {
    await api('POST', '/api/admin/overlay/rotate');
    toast('Токен сменён — обновите ссылки в OBS');
    await loadOverlays();
  } catch (err) {
    toast(err.message);
  }
});

// ── Старт ──────────────────────────────────────────────

selectKind('expense');
api('GET', '/api/admin/me')
  .then((me) => {
    if (!me.configured) showLogin('Админка не настроена: задайте ADMIN_PASSWORD_HASH на сервере');
    else if (me.authenticated) showAdmin();
    else showLogin();
  })
  .catch(() => showLogin('Нет связи с сервером'));
