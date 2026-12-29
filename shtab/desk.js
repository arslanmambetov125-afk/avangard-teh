import { esc } from "./lib.js";

const stamp = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Yekaterinburg", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"
});
const time = value => value && Number.isFinite(Date.parse(value)) ? stamp.format(new Date(value)) : "нет данных";
const amount = new Intl.NumberFormat("ru-RU", {maximumFractionDigits: 2});
const number = (value, currency = false) => Number.isFinite(value) ? amount.format(value) + (currency ? " ₽" : "") : "—";
const labels = new Map([["ok","Проверено"],["partial","Частично"],["waiting","Ожидаем запуск"],["failed","Сбой"]]);

function externalLink(raw) {
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(url.hostname)} ↗</a>`;
  } catch { return ""; }
}

// Historical activity uses a rolling 168-hour window. Open reviews are a separate current snapshot.
function pipelineMarkup(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "";
  const eventTime = x => typeof x === "string" ? time(x) : "нет данных";
  const label = x => typeof x === "string" && x.trim() ? esc(x) : "—";
  const week = [
    ["Новые карточки на проверку", "new_checks"],
    ["Первые контакты", "first_contacts"],
    ["Диалоги", "dialogues"],
    ["Предложения", "proposals"],
    ...(p.week?.web_threads !== undefined ? [["Обращения с сайта", "web_threads"]] : []),
    ["Готовы к оплате с сайта", "handoffs"]
  ];
  const items = Array.isArray(p.items) ? p.items.filter(x => x && typeof x === "object" && !Array.isArray(x)) : [];
  return `<section class="desk-week" aria-label="Продажи за последние семь суток">
    <div class="desk-list"><h3>Последние 7 суток</h3><span>Обновлено ${eventTime(p.updated_at)} · Уфа</span></div>
    <dl class="desk-week-${week.length}">${week.map(([title, field]) => `<div><dt>${title}</dt><dd>${number(p.week?.[field])}</dd></div>`).join("")}</dl>
    <div class="desk-meta">Число карточек показывает объём проверки. Прочерк означает отсутствие данных.</div>
    <div class="desk-list"><h3>Сейчас в работе</h3>
      <span>Открыто <b>${number(p.open)}</b> · На ручном разборе <b>${number(p.manual)}</b></span>
    </div>
    ${items.length ? `<ol>${items.map(x => `<li>
      <div><b>${label(x.stage)}</b><span>${label(x.channel)} · ${eventTime(x.at)}</span></div>
      <div><strong>${label(x.action)}</strong><span>${label(x.owner)}</span></div>
    </li>`).join("")}</ol>` : ""}
  </section>`;
}

const rows = list => Array.isArray(list) ? list.filter(x => x && typeof x === "object" && !Array.isArray(x)) : [];
const plain = x => typeof x === "string" ? x.trim() : "";
const materialKey = c => JSON.stringify([plain(c.channel), plain(c.name), plain(c.url)]);

function teamMarkup(t, opened) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return "";
  const agents = rows(t.agents);
  const campaigns = rows(t.campaigns);
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const count = n => valid(n) ? number(n) : "—";
  const label = x => esc(plain(x) || "—");
  const origin = new Map([["scheduled","По расписанию"],["manual","По запросу"],["unknown","Ждёт сверки"]]);
  const state = new Map([["review","Проверка"],["hold","Отложено"],["duplicate","Уже в базе"],["rejected","Не подходит"],["expired","Истёк срок"]]);
  const sent = rows(t.outbox).filter(m => /^[0-9a-f]{12,24}$/.test(plain(m.id)));
  const queue = rows(t.worklist);
  const progress = valid(t.sent) && valid(t.goal) && t.goal > 0;
  const sources = [
    ["По расписанию", t.scheduled], ["По запросу", t.manual],
    ["Без привязки", t.unknown], ["Кандидаты на проверку", t.pending]
  ];
  return `<section class="desk-team" aria-label="Работа агентов">
    <div class="desk-list"><h3>Работа агентов</h3><span>${label(t.day)} · Уфа</span>
      <span>Последнее письмо · ${time(plain(t.last_mail))}</span></div>
    <div class="desk-outreach">
      <div class="desk-target">
        <div><span>Отправлено писем</span><span>До плана <b>${count(t.gap)}</b></span></div>
        <strong>${count(t.sent)} <small>из ${count(t.goal)}</small></strong>
        ${progress ? `<progress aria-label="Выполнение плана по письмам" max="${t.goal}" value="${Math.min(t.goal,t.sent)}"></progress>` : ""}
      </div>
      <dl>${sources.map(([name, value]) => `<div><dt>${name}</dt><dd>${count(value)}</dd></div>`).join("")}</dl>
    </div>
    ${agents.length ? `<table class="desk-activity" aria-label="Последние результаты агентов">
      <thead><tr><th scope="col">Агент и время по Уфе</th><th scope="col">Результат</th><th scope="col">Следующий шаг</th></tr></thead>
      <tbody>${agents.map(a => `<tr>
        <th scope="row">${label(a.name)}<span>${time(plain(a.at))}</span></th>
        <td><span>Результат</span>${label(a.result)}</td>
        <td><span>Следующий шаг</span>${label(a.next)}</td>
      </tr>`).join("")}</tbody>
    </table>` : '<p class="desk-meta">Результатов по агентам пока нет.</p>'}
    <div class="desk-materials">
      ${sent.length ? `<details data-evidence="outbox" ${opened.has("outbox") ? "open" : ""}>
        <summary><b>Кому написали сегодня</b><span>Последние ${sent.length} · Gmail</span></summary>
        <div class="team-journal">${sent.map(m => `<div><a target="_blank" rel="noopener noreferrer" href="https://mail.google.com/mail/u/0/#all/${esc(m.id)}">${label(m.company)} ↗</a><span>${time(plain(m.at))} · ${origin.get(m.origin) || "Ждёт сверки"}</span></div>`).join("")}</div>
      </details>` : ""}
      ${queue.length ? `<details data-evidence="queue" ${opened.has("queue") ? "open" : ""}>
        <summary><b>Отбор компаний за неделю</b><span>Последние ${queue.length}</span></summary>
        <div class="team-journal">${queue.map(r => `<div><b>${label(r.company)}</b><span>${time(plain(r.at))} · ${state.get(r.state) || "Уточнить"}</span><small>${label(r.note)}</small></div>`).join("")}</div>
      </details>` : ""}
    </div>
    ${campaigns.length ? `<div class="desk-materials">
      <h4>Маркетинг · ${campaigns.length}</h4>
      ${campaigns.map((c,i) => {
        const link = externalLink(plain(c.url));
        return `<details data-material="${i}" ${opened.has(materialKey(c)) ? "open" : ""}>
          <summary><b>${label(c.name)}</b><span>${label(c.channel)} · ${label(c.state)}</span></summary>
          <p>${label(c.body)}</p>
          ${link ? `<div>Ссылка для публикации · ${link}</div>` : ""}
        </details>`;
      }).join("")}
    </div>` : ""}
  </section>`;
}

function markup(entry) {
  const d = entry.data;
  const head = `<div class="desk-top"><h3>Сегодня</h3><span>${d ? esc(time(d.as_of)) + " · Уфа" : "Уфа"}</span>
    <button type="button" class="desk-button" data-refresh-desk ${entry.busy ? "disabled" : ""}>${entry.busy ? "Обновляем…" : "Обновить сводку"}</button></div>`;
  const error = entry.error ? `<p class="desk-warn" role="alert">Сводка недоступна.${d ? " Показаны последние полученные данные." : ""}</p>` : "";
  if (!d) return head + error + (error ? "" : '<p role="status">Загружаем данные…</p>');
  const metrics = [["Поступления","cash_rub"],["Затраты","cost_rub"],["Остаток","net_rub"],["Счета","invoices"],
    ["Предложения","proposals"],["Диалоги","dialogues"],["Письма","email"],["Telegram","tg"]];
  const cards = d.cards;
  const renderCard = (card,i) => {
    const mine = card.owner === "me";
    const disabled = entry.busy || entry.error ? "disabled" : "";
    const draft = card.draft ? `<details data-index="${i}" ${entry.expanded.has(card.url) ? "open" : ""}>
      <summary>Черновик</summary><p>${esc(card.draft)}</p></details>` : "";
    return `<article class="desk-item">
      <div class="desk-body"><div class="desk-byline"><b>${mine ? "У меня" : "У команды"}</b> · ${time(card.at)} ${externalLink(card.url)}</div>
      <h4>${esc(card.title)}</h4><p>${esc(card.detail)}</p><strong>${esc(card.action)}</strong>${draft}</div>
      <div class="desk-actions" data-index="${i}">
        <button type="button" class="desk-button" data-owner="${mine ? "team" : "me"}" ${disabled}>${mine ? "Вернуть в работу" : "Разбираю я"}</button>
        <button type="button" class="desk-button" data-owner="closed" ${disabled}>Скрыть</button>
      </div></article>`;
  };
  const limit = 10;
  const more = cards.length - limit;
  const noun = more > 0 ? ({one:"карточка", few:"карточки", many:"карточек"})[new Intl.PluralRules("ru").select(more)] : "";
  const queue = cards.map(renderCard); // Preserve absolute indexes for drafts and owner actions.
  return head + error + `
    <div class="desk-stats">${metrics.map(([label,field]) =>
      `<div><span>${label}</span><b>${number(d.metrics[field],field.endsWith("_rub"))}</b></div>`
    ).join("")}</div>
    <div class="desk-meta">— нет данных · День по Уфе ${esc(d.day)}</div>
    <div class="desk-run"><b class="desk-${d.status}">${labels.get(d.status)}</b>
      <span>${esc(d.source)} · ${time(d.last_run)}</span><span>За запуск · проверено ${number(d.scanned)} · добавлено ${number(d.added)}</span></div>
    ${d.alerts.map(x => `<div class="desk-warn">${esc(x)}</div>`).join("")}
    ${teamMarkup(d.team, entry.openMaterials)}
    ${pipelineMarkup(d.pipeline)}
    <div class="desk-list"><h3>На проверку · ${cards.length}</h3>
      <span>Назначение меняет только ответственного за разбор. Сообщения не отправляются.</span></div>
    <div role="status" class="desk-note">${esc(entry.note)}</div>
    ${queue.slice(0, limit).join("") || '<p>Нет карточек для проверки.</p>'}
    ${more > 0 ? `<details class="desk-more" data-more="${entry.key}" ${entry.showMore ? "open" : ""}>
      <summary>Ещё ${more} ${noun}</summary>${queue.slice(limit).join("")}</details>` : ""}`;
}

// Use the existing authenticated client. Keep review state per project and only in memory.
export function createDesk(sb) {
  const cache = new Map();
  let host, active, timer;
  function paint(entry) {
    if (!host?.isConnected || active !== entry) return;
    host.querySelectorAll("details[data-more]").forEach(node => {
      if (node.dataset.more === entry.key) entry.showMore = node.open;
    });
    host.innerHTML = markup(entry);
    const campaigns = rows(entry.data?.team?.campaigns);
    host.querySelectorAll("details[data-evidence]").forEach(node => {
      const key = node.dataset.evidence;
      node.ontoggle = () => {
        if (node.isConnected) node.open ? entry.openMaterials.add(key) : entry.openMaterials.delete(key);
      };
    });
    host.querySelectorAll("details[data-material]").forEach(node => {
      const key = materialKey(campaigns[node.dataset.material]);
      node.ontoggle = () => {
        if (node.isConnected) node.open ? entry.openMaterials.add(key) : entry.openMaterials.delete(key);
      };
    });
    host.querySelectorAll("details[data-more]").forEach(node => {
      node.ontoggle = () => { if (node.isConnected) entry.showMore = node.open; };
    });
    host.querySelector("[data-refresh-desk]").onclick = () => refresh(entry.key);
    host.querySelectorAll("details[data-index]").forEach(node => {
      const url = entry.data.cards[node.dataset.index].url;
      node.ontoggle = () => {
        if (node.isConnected) node.open ? entry.expanded.add(url) : entry.expanded.delete(url);
      };
    });
    host.querySelectorAll("[data-owner]").forEach(button => {
      const card = entry.data.cards[button.parentElement.dataset.index];
      button.onclick = () => assign(entry, card, button.dataset.owner);
    });
  }

  async function rpc(name, params) {
    const request = sb.rpc(name, params);
    const result = await (typeof request.abortSignal === "function" && typeof AbortSignal.timeout === "function"
      ? request.abortSignal(AbortSignal.timeout(20000)) : request);
    if (result.error) throw new Error("RPC failed");
    return result.data;
  }

  async function refresh(key) {
    const entry = cache.get(key);
    if (!entry || entry !== active || entry.busy || document.hidden) return;
    entry.busy = true;
    paint(entry);
    try {
      const d = await rpc("shtab_desk_v1", {p_business:key});
      if (d?.business !== key || !labels.has(d.status) || !d.metrics || !Array.isArray(d.alerts) || !Array.isArray(d.cards)) throw new Error();
      const cards = d.cards.filter(c => typeof c?.url === "string" && c.url && ["me","team"].includes(c.owner));
      entry.data = {...d, cards};
      entry.error = false;
      entry.expanded = new Set(cards.filter(c => entry.expanded.has(c.url)).map(c => c.url));
    } catch { entry.error = true; }
    finally { entry.busy = false; paint(entry); }
  }

  async function assign(entry, card, owner) {
    if (entry !== active || entry.busy || entry.error || !entry.data.cards.includes(card)) return;
    if (!["closed","team","me"].includes(owner) || owner === card.owner) return;
    if (owner === "closed" && !window.confirm("Скрыть карточку из очереди проверки?")) return;
    entry.busy = true;
    entry.note = "Сохраняем…";
    paint(entry);
    try {
      const d = await rpc("shtab_desk_assign_v1", {
        p_business:entry.key, p_url:card.url, p_expected:card.owner, p_owner:owner
      });
      if (d?.ok !== true) throw new Error();
      entry.note = owner === "closed" ? "Карточка скрыта." : "Ответственный изменён.";
      if (owner === "closed") entry.data.cards = entry.data.cards.filter(c => c !== card);
      else card.owner = owner;
    } catch {
      entry.note = "Изменение не подтверждено. Сверьте карточку после обновления.";
      entry.error = true;
    } finally {
      entry.busy = false;
      if (active === entry) {
        paint(entry);
        refresh(entry.key);
      }
    }
  }

  const onVisible = () => { if (!document.hidden && active) refresh(active.key); };
  function mount(node) {
    const key = node?.dataset.desk;
    host = node;
    if (!["avelnaro","avangard"].includes(key)) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      active = null;
      return;
    }
    if (!cache.has(key)) cache.set(key, {key, expanded:new Set(), openMaterials:new Set(), note:""});
    const changed = active !== cache.get(key);
    active = cache.get(key);
    paint(active);
    if (changed) {
      clearInterval(timer);
      timer = setInterval(onVisible, 60000);
      document.addEventListener("visibilitychange", onVisible);
      refresh(key);
    }
  }
  return {mount, refresh, reset() { mount(null); cache.clear(); }};
}
