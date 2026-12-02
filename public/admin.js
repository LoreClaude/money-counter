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

async function showAdmin() {
  $('loginView').hidden = true;
  $('adminView').hidden = false;
  $('logout').hidden = false;
  await Promise.all([loadCategories(), loadOperations()]);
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

// ── Старт ──────────────────────────────────────────────

selectKind('expense');
api('GET', '/api/admin/me')
  .then((me) => {
    if (!me.configured) showLogin('Админка не настроена: задайте ADMIN_PASSWORD_HASH на сервере');
    else if (me.authenticated) showAdmin();
    else showLogin();
  })
  .catch(() => showLogin('Нет связи с сервером'));
