const state = {
  requests: [],
  vehicles: [],
  logs: [],
  overview: {},
  status: "",
};

const statusText = {
  pending: "待审批",
  approved: "已审批",
  dispatched: "已派车",
  completed: "已完成",
  rejected: "已驳回",
};

const actionText = {
  created: "提交",
  approved: "审批通过",
  rejected: "驳回",
  dispatched: "派车",
  completed: "归还",
};

const metricsConfig = [
  ["totalRequests", "申请总数"],
  ["pending", "待审批"],
  ["approved", "待派车"],
  ["dispatched", "已派车"],
  ["completed", "已完成"],
  ["availableCars", "可用车辆"],
];

const requestForm = document.querySelector("#requestForm");
const requestList = document.querySelector("#requestList");
const vehicleList = document.querySelector("#vehicleList");
const auditList = document.querySelector("#auditList");
const mileageHistoryList = document.querySelector("#mileageHistoryList");
const metrics = document.querySelector("#metrics");
const statusFilter = document.querySelector("#statusFilter");
const toast = document.querySelector("#toast");

initDefaults();
bindEvents();
loadAll();

function initDefaults() {
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 4 * 60 * 60 * 1000);
  requestForm.elements.startAt.value = toInputTime(start);
  requestForm.elements.endAt.value = toInputTime(end);
}

function bindEvents() {
  document.querySelector("#refreshBtn").addEventListener("click", loadAll);
  statusFilter.addEventListener("change", () => {
    state.status = statusFilter.value;
    loadRequests();
  });
  requestForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(requestForm).entries());
    await api("/api/requests", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    showToast("申请已提交");
    requestForm.reset();
    initDefaults();
    await loadAll();
  });
}

async function loadAll() {
  await Promise.all([loadOverview(), loadRequests(), loadVehicles()]);
}

async function loadOverview() {
  state.overview = await api("/api/overview");
  renderMetrics();
  renderMileageHistories();
}

async function loadRequests() {
  const suffix = state.status ? `?status=${encodeURIComponent(state.status)}` : "";
  const data = await api(`/api/requests${suffix}`);
  state.requests = data.requests;
  state.logs = data.logs;
  renderRequests();
  renderAudit();
}

async function loadVehicles() {
  const data = await api("/api/vehicles");
  state.vehicles = data.vehicles;
  renderVehicles();
}

function renderMetrics() {
  metrics.innerHTML = metricsConfig
    .map(([key, label]) => {
      const value = state.overview[key] ?? 0;
      return `<article class="metric"><span>${label}</span><strong>${value}</strong></article>`;
    })
    .join("");
}

function renderRequests() {
  if (!state.requests.length) {
    requestList.innerHTML = `<div class="empty">当前没有申请</div>`;
    return;
  }

  requestList.innerHTML = state.requests
    .map((request) => {
      const vehicle = state.vehicles.find((item) => item.id === request.vehicleId);
      return `
        <article class="request-card">
          <div class="request-head">
            <div class="request-title">
              <strong>${escapeHTML(request.destination)}</strong>
              <span>${escapeHTML(request.requester)} · ${escapeHTML(request.department)} · ${escapeHTML(request.phone)}</span>
            </div>
            <span class="status ${request.status}">${statusText[request.status]}</span>
          </div>
          <div class="request-meta">
            <span class="meta">车型：${escapeHTML(request.vehicleType)}</span>
            <span class="meta">事由：${escapeHTML(request.purpose)}</span>
            <span class="meta">开始：${formatTime(request.startAt)}</span>
            <span class="meta">结束：${formatTime(request.endAt)}</span>
            <span class="meta">车辆：${vehicle ? `${escapeHTML(vehicle.plateNo)} ${escapeHTML(vehicle.driver)}` : "未派车"}</span>
            <span class="meta">编号：${escapeHTML(request.id)}</span>
            ${request.rejectReason ? `<span class="meta">驳回原因：${escapeHTML(request.rejectReason)}</span>` : ""}
            ${request.returnMileage ? `<span class="meta">归还里程：${request.returnMileage.toLocaleString()} km（本次 +${request.mileageDelta.toLocaleString()} km）</span>` : ""}
          </div>
          <div class="request-actions">
            ${request.status === "pending" ? actionButton(request.id, "approve", "通过", "approve") : ""}
            ${request.status === "pending" || request.status === "approved" ? actionButton(request.id, "reject", "驳回", "reject") : ""}
            ${request.status === "approved" ? dispatchControl(request) : ""}
            ${request.status === "dispatched" ? returnControl(request, vehicle) : ""}
          </div>
        </article>
      `;
    })
    .join("");

  requestList.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", () => runAction(button.dataset.requestId, button.dataset.action));
  });
}

function actionButton(id, action, label, className) {
  return `<button class="action-btn ${className}" data-request-id="${id}" data-action="${action}">${label}</button>`;
}

function dispatchControl(request) {
  const options = state.vehicles
    .filter((vehicle) => vehicle.status === "available" && vehicle.type === request.vehicleType)
    .map((vehicle) => `<option value="${vehicle.id}">${escapeHTML(vehicle.plateNo)} · ${escapeHTML(vehicle.name)} · ${escapeHTML(vehicle.driver)}</option>`)
    .join("");
  if (!options) {
    return `<button class="action-btn" disabled>无可用${escapeHTML(request.vehicleType)}</button>`;
  }
  return `
    <select data-dispatch-for="${request.id}" aria-label="选择派车车辆">${options}</select>
    ${actionButton(request.id, "dispatch", "派车", "dispatch")}
  `;
}

function returnControl(request, vehicle) {
  const currentMileage = vehicle ? vehicle.mileage : 0;
  return `
    <input type="number" data-return-mileage-for="${request.id}" min="${currentMileage}" placeholder="归还里程(km)" aria-label="归还里程" title="当前里程：${currentMileage.toLocaleString()} km" />
    <span class="mileage-hint" title="当前里程">当前：${currentMileage.toLocaleString()} km</span>
    ${actionButton(request.id, "return", "归还", "complete")}
  `;
}

async function runAction(requestId, action) {
  const payload = { actor: actorForAction(action), note: noteForAction(action) };
  if (action === "reject") {
    const reason = window.prompt("填写驳回原因", "时间或车辆资源暂不满足");
    if (!reason) return;
    payload.note = reason;
  }
  if (action === "dispatch") {
    const select = document.querySelector(`[data-dispatch-for="${requestId}"]`);
    payload.vehicleId = select?.value || "";
    payload.note = "按车型和时间完成派车";
  }
  if (action === "return") {
    const input = document.querySelector(`[data-return-mileage-for="${requestId}"]`);
    const rawValue = input?.value?.trim();
    if (!rawValue) {
      showToast("请填写归还时的里程数");
      input?.focus();
      return;
    }
    const mileage = Number(rawValue);
    if (!Number.isFinite(mileage) || mileage <= 0) {
      showToast("里程数必须为正数");
      input?.focus();
      return;
    }
    const minMileage = Number(input.min || 0);
    if (mileage < minMileage) {
      showToast(`归还里程不能低于当前记录值 ${minMileage.toLocaleString()} km`);
      input?.focus();
      return;
    }
    payload.mileage = mileage;
  }

  await api(`/api/requests/${requestId}/${action}`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  showToast(actionDoneText(action));
  await loadAll();
}

function renderVehicles() {
  if (!state.vehicles.length) {
    vehicleList.innerHTML = `<div class="empty">暂无车辆</div>`;
    return;
  }

  vehicleList.innerHTML = state.vehicles
    .map((vehicle) => `
      <article class="vehicle-card">
        <div class="vehicle-row">
          <strong>${escapeHTML(vehicle.plateNo)}</strong>
          <span class="vehicle-state ${vehicle.status}">${vehicle.status === "available" ? "可用" : "占用"}</span>
        </div>
        <span>${escapeHTML(vehicle.name)} · ${escapeHTML(vehicle.type)} · ${vehicle.seats}座</span>
        <span>司机：${escapeHTML(vehicle.driver)} · 里程：${vehicle.mileage.toLocaleString()} km</span>
      </article>
    `)
    .join("");
}

function renderAudit() {
  const logs = [...state.logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 18);
  if (!logs.length) {
    auditList.innerHTML = `<div class="empty">暂无记录</div>`;
    return;
  }

  auditList.innerHTML = logs
    .map((log) => `
      <article class="audit-item">
        <strong>${actionText[log.action] || log.action} · ${escapeHTML(log.actor)}</strong>
        <span>${escapeHTML(log.requestId)} · ${formatDateTime(log.createdAt)}</span>
        <span>${escapeHTML(log.note)}</span>
      </article>
    `)
    .join("");
}

function renderMileageHistories() {
  if (!mileageHistoryList) return;
  const histories = state.overview?.mileageHistories || [];
  if (!histories.length) {
    mileageHistoryList.innerHTML = `<div class="empty">暂无里程记录</div>`;
    return;
  }

  mileageHistoryList.innerHTML = histories
    .map((vh) => `
      <article class="mileage-card">
        <div class="mileage-head">
          <strong>${escapeHTML(vh.plateNo)}</strong>
          <span class="mileage-current">当前：${vh.current.toLocaleString()} km</span>
        </div>
        <div class="mileage-sub">${escapeHTML(vh.name)}</div>
        ${vh.history.length === 0
          ? `<div class="mileage-empty">尚无归还记录</div>`
          : `<ul class="mileage-history">
              ${vh.history.map((h) => `
                <li>
                  <span class="mileage-date">${formatDateTime(h.returnAt)}</span>
                  <span class="mileage-requester">${escapeHTML(h.requester)}</span>
                  <span class="mileage-delta">+${h.mileageDelta.toLocaleString()} km</span>
                  <span class="mileage-total">→ ${h.mileage.toLocaleString()} km</span>
                </li>
              `).join("")}
            </ul>`
        }
      </article>
    `)
    .join("");
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    showToast(data.error || "请求失败");
    throw new Error(data.error || "request failed");
  }
  return data;
}

function actorForAction(action) {
  return {
    approve: "车队主管",
    reject: "审批人",
    dispatch: "调度员",
    return: "调度员",
  }[action] || "系统";
}

function noteForAction(action) {
  return {
    approve: "确认申请信息后通过",
    reject: "申请不符合当前调度安排",
    dispatch: "完成车辆调度",
    return: "车辆已归还并释放",
  }[action] || "";
}

function actionDoneText(action) {
  return {
    approve: "已审批通过",
    reject: "已驳回",
    dispatch: "已派车",
    return: "已归还",
  }[action] || "操作完成";
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 2200);
}

function toInputTime(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatTime(value) {
  return value.replace("T", " ");
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
