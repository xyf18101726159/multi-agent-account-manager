/* AItogether 界面层（docs/DESIGN.md）
   全屏视图 + 左侧分组导航，入口在上游图标列（注入）与右下角悬浮按钮。
   只通过既有 Tauri 命令调用后端，不侵入上游 main.ts 的状态管理。 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { THEMES, applyTheme, getStoredTheme } from "./theme";
import "./aitogether.css";

type FleetAccount = {
  provider: string; uuid: string; alias: string; authState: string;
  quotaPercent: number | null; quotaText: string | null;
  cookieExpiresAtMs: number | null; cookieSessionOnly: boolean; hasProxy: boolean;
};
type HealthItem = { scope: string; name: string; status: string; detail: string };
type SideChat = {
  sessionId: string; title: string; updatedAtMs: number | null;
  messageCount: number | null; archived: boolean; systemKind: string | null;
};
type JobCard = {
  accountUuid: string; sessionId: string; sessionTitle: string;
  roleName: string; rules: string; progressMemo: string; updatedAtMs: number;
} | null;
type JobTemplate = { id: string; roleName: string; rules: string };
type Handover = {
  id: string; fromAccountUuid: string; fromSessionId: string; roleName: string;
  background: string; progress: string; outputs: string; nextSteps: string; createdAtMs: number;
};
type SharedLink = { id: string; title: string; url: string; createdAtMs: number };
type SharedFile = { id: string; title: string; storedName: string; sizeBytes: number; tags: string[]; createdAtMs: number };
type VaultMeta = {
  id: string; kind: string; label: string; site: string; username: string;
  notes: string; createdAtMs: number; updatedAtMs: number;
};
type SearchHit = {
  kind: string; title: string; snippet: string; groupId?: string; messageId?: string;
  accountUuid?: string; accountAlias?: string; sessionId?: string; threadUrl?: string; createdAtMs: number;
};
type StageMedia = {
  kind: string; url: string; mimeType?: string; name?: string;
  localPath?: string; textPreview?: string; sizeBytes?: number;
};
type HistoryMsg = { role: string; text: string; seq: number | null; messageId: string | null; media?: StageMedia[] };
type ApprovalOption = { label: string; decision: string; destructive: boolean };
type ApprovalReq = { approvalId: string; summary: string; options: ApprovalOption[]; messageRevision: number | null; allowAlwaysScope: string | null; [k: string]: unknown };
type StageResult = { status: string; text?: string; threadUrl?: string; approval?: ApprovalReq; media?: StageMedia[] };
type SentinelStatus = {
  uuid: string; health: string; consecutiveFailures: number;
  lastOkMs: number | null; lastCheckMs: number | null; lastError: string | null;
};
type MkSettings = {
  smartDispatchEnabled: boolean; autoSelectByQuotaEnabled: boolean;
  autoApproveExemptAccounts: string[]; autoApproveExemptHosts: string[];
  quotaAlertEnabled: boolean; quotaAlertThresholdPercent: number; cookieExpiryWarnDays: number;
  requireProxyBeforeLogin: boolean;
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const fmtTime = (ms?: number | null) =>
  ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "—";
const quotaClass = (p: number) => (p < 15 ? "bad" : p < 50 ? "warn" : "");

let fleet: FleetAccount[] = [];
let view: HTMLElement | null = null;
let bodyEl: HTMLElement | null = null;
let currentTab = "fleet";
let sideChats: SideChat[] = [];
let sideChatAccount = "";
let jobSession = "";
let handovers: Handover[] = [];
let stageAccount = "";
let stageSession = "";
let stageMessages: HistoryMsg[] = [];
let stageApproval: ApprovalReq | null = null;
const stageBriefed = new Set<string>();
type QueuedMsg = { accountUuid: string; sessionId: string; text: string; atMs: number };
const QUEUE_KEY = "aitogether_send_queue_v1";
function loadQueue(): QueuedMsg[] {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); } catch { return []; }
}
function saveQueue(q: QueuedMsg[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
}
let stageJobCard: Exclude<JobCard, null> | null = null;
let stageRedraw: (() => void) | null = null;
let stageListenReady = false;
function ensureStageListener() {
  if (stageListenReady) return;
  stageListenReady = true;
  void listen<{ accountUuid: string; sessionId: string | null; text: string }>(
    "aitogether-stage-progress",
    (ev) => {
      const p = ev.payload;
      if (p.accountUuid !== stageAccount) return;
      if ((p.sessionId || "") !== stageSession) return;
      const m = stageMessages.find((x) => x.messageId === "__streaming__");
      if (m) {
        m.text = p.text;
        if (stageRedraw) stageRedraw();
      }
    }
  ).catch(() => {});
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(cmd, args);
}

function errBox(e: unknown): string {
  return `<div class="ait-err">${esc(e instanceof Error ? e.message : e)}</div>`;
}

function accountOptions(selected: string, museOnly = false): string {
  return fleet
    .filter((a) => !museOnly || a.provider === "muse")
    .map(
      (a) =>
        `<option value="${esc(a.uuid)}" ${a.uuid === selected ? "selected" : ""}>${esc(a.alias)}（${esc(a.provider)}）</option>`
    )
    .join("");
}

function setBody(html: string) {
  if (bodyEl) bodyEl.innerHTML = html;
}

/* ---------- 舰队 ---------- */
async function renderFleet() {
  setBody(`<div class="ait-muted">加载中…</div>`);
  try {
    fleet = await call<FleetAccount[]>("fleet_overview");
    const healthMap = new Map<string, SentinelStatus>();
    await call<SentinelStatus[]>("sentinel_status")
      .then((list) => list.forEach((x) => healthMap.set(x.uuid, x)))
      .catch(() => {});
    const healthTitle = (h?: SentinelStatus) =>
      !h || h.health === "unknown"
        ? "协议健康：尚未探活"
        : h.health === "ok"
          ? `协议健康：正常（上次探活 ${fmtTime(h.lastOkMs)}）`
          : `协议健康：${h.health === "down" ? "连续异常" : "偶发异常"}${h.lastError ? "：" + h.lastError : ""}`;
    const loggedIn = fleet.filter((a) => a.authState === "authenticated").length;
    const lowQuota = fleet.filter((a) => a.quotaPercent !== null && a.quotaPercent < 15).length;
    const cards = fleet
      .map((a) => {
        const q = a.quotaPercent;
        const h = healthMap.get(a.uuid);
        return `<div class="ait-card">
          <div class="ait-row"><span class="t grow"><span class="ait-dot ${h?.health ?? "unknown"}" title="${esc(healthTitle(h))}"></span>${esc(a.alias)}</span>
            <span class="ait-badge">${esc(a.provider)}</span>
            <span class="ait-badge ${a.authState === "authenticated" ? "ok" : a.authState === "logged_out" ? "bad" : "warn"}">${
              a.authState === "authenticated" ? "已登录" : a.authState === "logged_out" ? "已退出" : "未知"
            }</span></div>
          ${q === null ? `<div class="ait-muted">额度未知</div>` : `<div class="ait-bar"><i class="${quotaClass(q)}" style="width:${q}%"></i></div><div class="ait-muted">剩余 ${q}%${a.quotaText ? " · " + esc(a.quotaText) : ""}</div>`}
          <div class="ait-muted">Cookie ${a.cookieSessionOnly ? "会话型" : "到期 " + fmtTime(a.cookieExpiresAtMs)} · 代理 ${a.hasProxy ? "已配" : "直连"}</div>
          <div class="ait-row" style="margin-top:8px">
            <button class="ait-btn primary" data-open-acc="${esc(a.uuid)}" data-prov="${esc(a.provider)}">打开账号</button>
            ${a.provider === "muse" ? `<button class="ait-btn" data-stage-acc="${esc(a.uuid)}">协议舞台</button>
            <button class="ait-btn" data-side-acc="${esc(a.uuid)}">旁聊目录</button>` : ""}
          </div>
        </div>`;
      })
      .join("");
    setBody(`
      <div class="ait-stats">
        <div class="ait-stat"><b>${fleet.length}</b><span>账号总数</span></div>
        <div class="ait-stat"><b>${loggedIn}</b><span>已登录</span></div>
        <div class="ait-stat"><b>${lowQuota}</b><span>额度告急（&lt;15%）</span></div>
        <div class="ait-stat ait-stat-act">
          <button class="ait-btn" data-act="refresh">刷新</button>
          <button class="ait-btn primary" data-act="health">一键健康体检</button>
        </div>
      </div>
      <div id="ait-health"></div>
      <div class="ait-card"><div class="t">快速新增 Muse 账号</div>
        <div class="ait-muted">只填备注名、选个时区就能创建（时区选你打算绑的节点所在地区）。代理不在这里填：创建后去顶栏「代理池」导入机场订阅、给这个号绑节点，再回来登录。</div>
        <div class="ait-row" style="margin-top:8px">
          <input class="ait-input grow" id="ait-add-alias" placeholder="备注名（如：主力号 / 写小说号）" style="margin:0">
          <select id="ait-add-tz" style="width:auto">
            <option value="">时区：跟随系统</option>
            <option value="America/New_York">美国东部 · 纽约</option>
            <option value="America/Los_Angeles">美国西部 · 洛杉矶</option>
            <option value="Asia/Tokyo">日本 · 东京</option>
            <option value="Asia/Taipei">台湾 · 台北</option>
            <option value="Asia/Shanghai">中国 · 上海</option>
          </select>
          <button class="ait-btn primary" id="ait-add-go">创建账号</button>
        </div>
        <div id="ait-add-msg" style="margin-top:6px"></div></div>
      <div class="ait-grid">${cards || `<div class="ait-muted">还没有账号</div>`}</div>`);
    bodyEl!.querySelectorAll("[data-open-acc]").forEach((b) =>
      b.addEventListener("click", async () => {
        const el = b as HTMLElement;
        await call("switch_account", { providerId: el.dataset.prov, uuid: el.dataset.openAcc }).catch(() => {});
        if (view) view.hidden = true;
      })
    );
    bodyEl!.querySelectorAll("[data-stage-acc]").forEach((b) =>
      b.addEventListener("click", () => {
        const uuid = (b as HTMLElement).dataset.stageAcc!;
        stageAccount = uuid; sideChatAccount = uuid; stageSession = ""; stageMessages = [];
        switchTab("stage");
      })
    );
    bodyEl!.querySelectorAll("[data-side-acc]").forEach((b) =>
      b.addEventListener("click", () => {
        sideChatAccount = (b as HTMLElement).dataset.sideAcc!;
        switchTab("side");
      })
    );
    const addBtn = bodyEl!.querySelector<HTMLButtonElement>("#ait-add-go")!;
    addBtn.addEventListener("click", async () => {
      const alias = bodyEl!.querySelector<HTMLInputElement>("#ait-add-alias")!.value.trim();
      const tz = bodyEl!.querySelector<HTMLSelectElement>("#ait-add-tz")!.value;
      const msg = bodyEl!.querySelector("#ait-add-msg")!;
      addBtn.disabled = true;
      try {
        const saved = await call<boolean>("add_account", {
          providerId: "muse", alias, proxyUrl: "", timezone: tz,
          rawCookies: undefined, proxyPoolId: undefined, proxyPoolNodeId: undefined,
          proxyViaRelay: undefined, proxyRelayUrl: undefined, proxySkipSystemProxy: undefined,
          groupName: undefined,
        });
        msg.innerHTML = saved
          ? `<div class="ait-muted">已创建。下一步：去顶栏「代理池」导入机场订阅，给这个号绑一个与时区同地区的节点，然后在左侧账号列表点它登录（未绑节点登录会被隔离闸门拦下，是故意的）。点上方「刷新」可看到新账号。</div>`
          : `<div class="ait-err">创建未成功，请重试或用左侧列表的「新增」入口。</div>`;
      } catch (e) { msg.innerHTML = errBox(e); }
      finally { addBtn.disabled = false; }
    });
    bodyEl!.querySelector('[data-act="refresh"]')!.addEventListener("click", renderFleet);
    bodyEl!.querySelector('[data-act="health"]')!.addEventListener("click", async () => {
      const box = bodyEl!.querySelector("#ait-health")!;
      box.innerHTML = `<div class="ait-muted">体检中…</div>`;
      try {
        const items = await call<HealthItem[]>("health_check");
        box.innerHTML =
          `<div class="ait-card"><div class="t">体检结果</div>` +
          items
            .map(
              (i) =>
                `<div class="ait-row"><span class="ait-badge ${i.status === "ok" ? "ok" : i.status === "warn" ? "warn" : "bad"}">${esc(i.name)}</span><span class="grow">${esc(i.scope)}</span><span class="ait-muted">${esc(i.detail)}</span></div>`
            )
            .join("") +
          `</div>`;
      } catch (e) {
        box.innerHTML = errBox(e);
      }
    });
  } catch (e) {
    setBody(errBox(e));
  }
}

/* ---------- 旁聊 ---------- */
async function renderSideChats() {
  if (!fleet.length) fleet = await call<FleetAccount[]>("fleet_overview").catch(() => []);
  const museAccounts = fleet.filter((a) => a.provider === "muse");
  if (!sideChatAccount && museAccounts.length) sideChatAccount = museAccounts[0].uuid;
  setBody(`<div class="ait-narrow">
    <label>选择 Muse 账号</label>
    <div class="ait-row"><select id="ait-sc-acc" class="grow">${accountOptions(sideChatAccount, true)}</select>
    <button class="ait-btn primary" id="ait-sc-load">拉取旁聊</button></div>
    <div class="ait-muted">系统功能旁聊（内置大脑/翻译/网关）请勿删除，它们是软件内部功能在用的。</div>
    <div id="ait-sc-list" style="margin-top:10px"></div></div>`);
  const sel = bodyEl!.querySelector<HTMLSelectElement>("#ait-sc-acc")!;
  sel.addEventListener("change", () => (sideChatAccount = sel.value));
  bodyEl!.querySelector("#ait-sc-load")!.addEventListener("click", async () => {
    const list = bodyEl!.querySelector("#ait-sc-list")!;
    list.innerHTML = `<div class="ait-muted">拉取中…</div>`;
    try {
      sideChats = await call<SideChat[]>("list_account_side_chats", {
        accountKey: { providerId: "muse", uuid: sideChatAccount },
      });
      list.innerHTML = sideChats
        .map(
          (s) => `<div class="ait-card">
            <div class="ait-row"><span class="t grow">${esc(s.title)}</span>
            ${s.systemKind ? `<span class="ait-badge warn">系统功能 · 勿删</span>` : ""}${s.archived ? `<span class="ait-badge">已归档</span>` : ""}</div>
            <div class="ait-muted">${s.messageCount ?? "?"} 条消息 · 更新于 ${fmtTime(s.updatedAtMs)}</div>
            <div class="ait-row" style="margin-top:6px">
              <button class="ait-btn primary" data-stage="${esc(s.sessionId)}">在协议舞台打开</button>
              <button class="ait-btn" data-job="${esc(s.sessionId)}">岗位卡</button>
              <button class="ait-btn" data-hand="${esc(s.sessionId)}">生成交接包</button>
            </div></div>`
        )
        .join("") || `<div class="ait-muted">没有会话</div>`;
      list.querySelectorAll("[data-stage]").forEach((b) =>
        b.addEventListener("click", () => {
          stageAccount = sideChatAccount;
          stageSession = (b as HTMLElement).dataset.stage!;
          stageMessages = [];
          switchTab("stage");
        })
      );
      list.querySelectorAll("[data-job]").forEach((b) =>
        b.addEventListener("click", () => {
          jobSession = (b as HTMLElement).dataset.job!;
          switchTab("job");
        })
      );
      list.querySelectorAll("[data-hand]").forEach((b) =>
        b.addEventListener("click", () => {
          jobSession = (b as HTMLElement).dataset.hand!;
          switchTab("handover");
        })
      );
    } catch (e) {
      list.innerHTML = errBox(e);
    }
  });
}

/* ---------- 岗位卡 ---------- */
async function renderJob() {
  if (!fleet.length) fleet = await call<FleetAccount[]>("fleet_overview").catch(() => []);
  if (!sideChatAccount) {
    const m = fleet.find((a) => a.provider === "muse");
    if (m) sideChatAccount = m.uuid;
  }
  const allCards = await call<Exclude<JobCard, null>[]>("job_card_list").catch(() => [] as Exclude<JobCard, null>[]);
  setBody(`<div class="ait-cols">
    <div class="ait-col">
      <div class="ait-card"><div class="t">定位会话</div>
        <label>Muse 账号</label><select id="ait-job-acc">${accountOptions(sideChatAccount, true)}</select>
        <label>会话（先在「旁聊目录」拉取，或直接填 session id）</label>
        <select id="ait-job-sess">
          ${sideChats.map((s) => `<option value="${esc(s.sessionId)}" ${s.sessionId === jobSession ? "selected" : ""}>${esc(s.title)}</option>`).join("")}
        </select>
        <input class="ait-input" id="ait-job-sess-manual" placeholder="或手动输入 session id" value="${esc(jobSession)}">
        <button class="ait-btn primary" id="ait-job-load">读取岗位卡</button>
        <label>套用模板</label><select id="ait-job-tpl"></select>
      </div>
      <div class="ait-card"><div class="t">已有岗位卡（${allCards.length}）</div>
        ${allCards.map((c) => `<div class="ait-row" style="margin-top:6px"><span class="grow"><b>${esc(c.roleName || "未命名岗位")}</b><br><span class="ait-muted">${esc(c.sessionTitle || c.sessionId.slice(0, 18))}</span></span><button class="ait-btn" data-card="${esc(c.accountUuid)}|${esc(c.sessionId)}">打开</button></div>`).join("") || `<div class="ait-muted">还没有岗位卡</div>`}
      </div>
    </div>
    <div class="ait-col"><div id="ait-job-form"><div class="ait-card"><div class="ait-muted">从左侧选择会话读取岗位卡，或打开一张已有岗位卡。</div></div></div></div>
  </div>`);
  const accSel = bodyEl!.querySelector<HTMLSelectElement>("#ait-job-acc")!;
  accSel.addEventListener("change", () => (sideChatAccount = accSel.value));
  const tplSel = bodyEl!.querySelector<HTMLSelectElement>("#ait-job-tpl")!;
  const templates = await call<JobTemplate[]>("job_card_templates").catch(() => [] as JobTemplate[]);
  tplSel.innerHTML = `<option value="">套用模板…</option>` + templates.map((t, i) => `<option value="${i}">${esc(t.roleName)}</option>`).join("");
  const formBox = bodyEl!.querySelector("#ait-job-form")!;
  const showForm = (card: Exclude<JobCard, null> | null, tpl?: JobTemplate) => {
    formBox.innerHTML = `<div class="ait-card"><div class="t">${card ? "编辑岗位卡" : "新建岗位卡"}</div>
      <label>岗位名称</label><input class="ait-input" id="ait-jf-role" value="${esc(card?.roleName ?? tpl?.roleName ?? "")}">
      <label>角色规矩</label><textarea id="ait-jf-rules" rows="8">${esc(card?.rules ?? tpl?.rules ?? "")}</textarea>
      <label>进度备忘</label><textarea id="ait-jf-memo" rows="5">${esc(card?.progressMemo ?? "")}</textarea>
      <div class="ait-row"><button class="ait-btn primary" id="ait-jf-save">保存岗位卡</button>
      ${card ? `<button class="ait-btn danger" id="ait-jf-del">删除</button>` : ""}</div></div>`;
    formBox.querySelector("#ait-jf-save")!.addEventListener("click", async () => {
      const sid = (bodyEl!.querySelector<HTMLInputElement>("#ait-job-sess-manual")!.value || jobSession).trim();
      if (!sid) return alert("请先选择或填写会话 id");
      jobSession = sid;
      const sessTitle = sideChats.find((s) => s.sessionId === sid)?.title ?? card?.sessionTitle ?? "";
      try {
        await call("job_card_put", {
          accountUuid: sideChatAccount, sessionId: sid, sessionTitle: sessTitle,
          roleName: formBox.querySelector<HTMLInputElement>("#ait-jf-role")!.value,
          rules: formBox.querySelector<HTMLTextAreaElement>("#ait-jf-rules")!.value,
          progressMemo: formBox.querySelector<HTMLTextAreaElement>("#ait-jf-memo")!.value,
        });
        alert("岗位卡已保存");
        renderJob();
      } catch (e) { alert(String(e)); }
    });
    const del = formBox.querySelector("#ait-jf-del");
    if (del) del.addEventListener("click", async () => {
      await call("job_card_delete", { accountUuid: sideChatAccount, sessionId: jobSession }).catch((e) => alert(String(e)));
      renderJob();
    });
  };
  tplSel.addEventListener("change", () => {
    const t = templates[Number(tplSel.value)];
    if (t) showForm(null, t);
  });
  const loadCard = async () => {
    const sid = (bodyEl!.querySelector<HTMLInputElement>("#ait-job-sess-manual")!.value || jobSession).trim();
    if (!sid) return alert("请先选择或填写会话 id");
    jobSession = sid;
    try {
      const card = await call<JobCard>("job_card_get", { accountUuid: sideChatAccount, sessionId: sid });
      showForm(card);
      if (!card) formBox.insertAdjacentHTML("afterbegin", `<div class="ait-muted" style="margin-bottom:8px">这个会话还没有岗位卡，填好后保存即可创建。</div>`);
    } catch (e) { formBox.innerHTML = errBox(e); }
  };
  bodyEl!.querySelector("#ait-job-load")!.addEventListener("click", loadCard);
  bodyEl!.querySelectorAll("[data-card]").forEach((b) =>
    b.addEventListener("click", () => {
      const [acc, sid] = (b as HTMLElement).dataset.card!.split("|");
      sideChatAccount = acc;
      jobSession = sid;
      bodyEl!.querySelector<HTMLInputElement>("#ait-job-sess-manual")!.value = sid;
      const accEl = bodyEl!.querySelector<HTMLSelectElement>("#ait-job-acc");
      if (accEl) accEl.value = acc;
      void loadCard();
    })
  );
  if (jobSession) void loadCard();
}

/* ---------- 交接包 ---------- */
async function renderHandover() {
  handovers = await call<Handover[]>("handover_list").catch(() => []);
  setBody(`<div class="ait-cols">
    <div class="ait-col">
      <div class="ait-card"><div class="t">新建交接包</div>
        <div class="ait-muted">来源账号/会话沿用「旁聊目录」的选择${jobSession ? `，当前会话：${esc(jobSession)}` : ""}</div>
        <label>岗位名称</label><input class="ait-input" id="ait-h-role">
        <label>背景与目标</label><textarea id="ait-h-bg" rows="4"></textarea>
        <label>已完成进度</label><textarea id="ait-h-prog" rows="4"></textarea>
        <label>关键产出（文件/链接）</label><textarea id="ait-h-out" rows="3"></textarea>
        <label>下一步</label><textarea id="ait-h-next" rows="3"></textarea>
        <button class="ait-btn primary" id="ait-h-create">创建交接包</button></div>
    </div>
    <div class="ait-col" id="ait-h-list">${handovers
      .map(
        (h) => `<div class="ait-card"><div class="ait-row"><span class="t grow">${esc(h.roleName || "交接包")}</span><span class="ait-muted">${fmtTime(h.createdAtMs)}</span></div>
        <div class="ait-muted">进度：${esc(h.progress.slice(0, 120))}</div>
        <div class="ait-row" style="margin-top:6px"><button class="ait-btn" data-render="${esc(h.id)}">生成交接全文</button>
        <button class="ait-btn danger" data-del="${esc(h.id)}">删除</button></div>
        <div data-out="${esc(h.id)}"></div>
        <div class="ait-row" style="margin-top:6px">
          <select data-dacc="${esc(h.id)}" style="width:auto">${accountOptions("", true)}</select>
          <input class="ait-input" style="flex:1;margin:0" data-dsess="${esc(h.id)}" placeholder="目标会话 id（留空 = 新开会话）">
          <button class="ait-btn primary" data-deliver="${esc(h.id)}">投递</button></div>
        <div data-dout="${esc(h.id)}"></div></div>`
      )
      .join("") || `<div class="ait-muted">还没有交接包</div>`}</div>
  </div>`);
  bodyEl!.querySelector("#ait-h-create")!.addEventListener("click", async () => {
    const v = (id: string) => bodyEl!.querySelector<HTMLTextAreaElement | HTMLInputElement>(id)!.value;
    try {
      await call("handover_create", {
        title: v("#ait-h-role") || "交接包",
        fromAccountUuid: sideChatAccount, fromSessionId: jobSession || null, fromSessionTitle: null,
        roleName: v("#ait-h-role"), background: v("#ait-h-bg"), progress: v("#ait-h-prog"),
        outputs: v("#ait-h-out"), nextSteps: v("#ait-h-next"),
      });
      if (jobSession) {
        const card = await call<JobCard>("job_card_get", { accountUuid: sideChatAccount, sessionId: jobSession }).catch(() => null);
        if (card) {
          await call("job_card_put", {
            accountUuid: sideChatAccount, sessionId: jobSession, sessionTitle: card.sessionTitle,
            roleName: card.roleName, rules: card.rules, progressMemo: v("#ait-h-prog"),
          }).catch(() => {});
        }
      }
      renderHandover();
    } catch (e) { alert(String(e)); }
  });
  bodyEl!.querySelectorAll("[data-render]").forEach((b) =>
    b.addEventListener("click", async () => {
      const id = (b as HTMLElement).dataset.render!;
      const md = await call<string>("handover_render_markdown", { id }).catch((e) => String(e));
      const out = bodyEl!.querySelector(`[data-out="${CSS.escape(id)}"]`)!;
      out.innerHTML = `<div class="ait-pre">${esc(md)}</div><button class="ait-btn" style="margin-top:6px">复制全文</button>`;
      out.querySelector("button")!.addEventListener("click", () => navigator.clipboard.writeText(md));
    })
  );
  bodyEl!.querySelectorAll("[data-deliver]").forEach((b) =>
    b.addEventListener("click", async () => {
      const id = (b as HTMLElement).dataset.deliver!;
      const acc = bodyEl!.querySelector<HTMLSelectElement>(`[data-dacc="${CSS.escape(id)}"]`)!.value;
      const sess = bodyEl!.querySelector<HTMLInputElement>(`[data-dsess="${CSS.escape(id)}"]`)!.value.trim();
      const out = bodyEl!.querySelector(`[data-dout="${CSS.escape(id)}"]`)!;
      if (!acc) { out.innerHTML = `<div class="ait-err">请先选择目标 Muse 账号</div>`; return; }
      out.innerHTML = `<div class="ait-muted">投递中…对方正在阅读并确认接手</div>`;
      (b as HTMLButtonElement).disabled = true;
      try {
        const reply = await call<string>("handover_deliver", {
          packageId: id,
          targetKey: { providerId: "muse", uuid: acc },
          targetSessionId: sess || null,
        });
        out.innerHTML = `<div class="ait-card"><div class="t">对方回复</div><div class="ait-pre">${esc(reply)}</div></div>`;
      } catch (e) {
        out.innerHTML = errBox(e);
      } finally {
        (b as HTMLButtonElement).disabled = false;
      }
    })
  );
  bodyEl!.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      await call("handover_delete", { id: (b as HTMLElement).dataset.del }).catch((e) => alert(String(e)));
      renderHandover();
    })
  );
}

/* ---------- 共享库 ---------- */
async function renderShared() {
  const [links, files] = await Promise.all([
    call<SharedLink[]>("shared_list_links").catch(() => [] as SharedLink[]),
    call<SharedFile[]>("shared_list_files").catch(() => [] as SharedFile[]),
  ]);
  setBody(`<div class="ait-cols">
    <div class="ait-col"><div class="ait-card"><div class="t">快捷链接（全账号共用）</div>
      ${links.map((l) => `<div class="ait-row" style="margin-top:6px"><a href="#" class="grow" data-open="${esc(l.url)}">${esc(l.title)}</a><button class="ait-btn danger" data-ldel="${esc(l.id)}">删</button></div>`).join("") || `<div class="ait-muted">暂无</div>`}
      <label>标题</label><input class="ait-input" id="ait-l-title">
      <label>网址</label><input class="ait-input" id="ait-l-url" placeholder="https://">
      <button class="ait-btn primary" id="ait-l-add">添加链接</button></div></div>
    <div class="ait-col"><div class="ait-card"><div class="t">知识 / 素材文件（存入后全账号可用）</div>
      ${files.map((f) => `<div class="ait-row" style="margin-top:6px"><span class="grow">${esc(f.title)}</span><span class="ait-muted">${(f.sizeBytes / 1024).toFixed(1)} KB</span><button class="ait-btn danger" data-fdel="${esc(f.id)}">删</button></div>`).join("") || `<div class="ait-muted">暂无</div>`}
      <label>本地文件路径</label><input class="ait-input" id="ait-f-path" placeholder="如 D:\\资料\\设定集.md">
      <button class="ait-btn primary" id="ait-f-add">存入共享库</button></div></div>
  </div>`);
  bodyEl!.querySelectorAll("[data-open]").forEach((a) =>
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      invoke("open_external_url", { url: (a as HTMLElement).dataset.open }).catch(() => {});
    })
  );
  bodyEl!.querySelector("#ait-l-add")!.addEventListener("click", async () => {
    const v = (id: string) => bodyEl!.querySelector<HTMLInputElement>(id)!.value;
    await call("shared_add_link", { title: v("#ait-l-title"), url: v("#ait-l-url") }).catch((e) => alert(String(e)));
    renderShared();
  });
  bodyEl!.querySelectorAll("[data-ldel]").forEach((b) =>
    b.addEventListener("click", async () => { await call("shared_delete_link", { id: (b as HTMLElement).dataset.ldel }).catch(() => {}); renderShared(); })
  );
  bodyEl!.querySelector("#ait-f-add")!.addEventListener("click", async () => {
    const path = bodyEl!.querySelector<HTMLInputElement>("#ait-f-path")!.value.trim();
    if (!path) return;
    await call("shared_add_file", { sourcePath: path }).catch((e) => alert(String(e)));
    renderShared();
  });
  bodyEl!.querySelectorAll("[data-fdel]").forEach((b) =>
    b.addEventListener("click", async () => { await call("shared_delete_file", { id: (b as HTMLElement).dataset.fdel }).catch(() => {}); renderShared(); })
  );
}

/* ---------- 保险库 ---------- */
async function renderVault() {
  const entries = await call<VaultMeta[]>("vault_list_entries").catch((e) => {
    setBody(errBox(e));
    return [] as VaultMeta[];
  });
  setBody(`<div class="ait-cols">
    <div class="ait-col">
      <div class="ait-muted" style="margin-bottom:8px">敏感凭证加密存储（AES-256-GCM，主密钥由系统 DPAPI 保护）。列表只显示元信息，点「查看」才解密。</div>
      ${entries
        .map(
          (e) => `<div class="ait-card"><div class="ait-row"><span class="t grow">${esc(e.label)}</span><span class="ait-badge">${esc(e.kind)}</span></div>
          <div class="ait-muted">${esc(e.username)} ${e.site ? "· " + esc(e.site) : ""} · 更新于 ${fmtTime(e.updatedAtMs)}</div>
          <div class="ait-row" style="margin-top:6px"><button class="ait-btn" data-reveal="${esc(e.id)}">查看密钥</button>
          <button class="ait-btn danger" data-vdel="${esc(e.id)}">删除</button></div>
          <div data-secret="${esc(e.id)}"></div></div>`
        )
        .join("") || `<div class="ait-muted">还没有凭证</div>`}
    </div>
    <div class="ait-col">
      <div class="ait-card"><div class="t">新增凭证</div>
        <label>标题（如：番茄作家后台 / Cloudflare）</label><input class="ait-input" id="ait-v-title">
        <label>类型</label><select id="ait-v-kind">
          <option value="website">网站账号</option><option value="api_key">API 密钥</option>
          <option value="cloud">云服务</option><option value="ssh">SSH 密钥</option><option value="totp">TOTP 种子</option><option value="other">其他</option></select>
        <label>用户名 / 账号</label><input class="ait-input" id="ait-v-user">
        <label>密码 / 密钥 / 种子</label><input class="ait-input" id="ait-v-secret" type="password">
        <label>网址</label><input class="ait-input" id="ait-v-url">
        <label>备注</label><input class="ait-input" id="ait-v-notes">
        <button class="ait-btn primary" id="ait-v-add">加密保存</button></div>
      <div class="ait-card"><div class="t">主密钥备份（重要）</div>
        <div class="ait-muted">保险库和账号库加密都靠这把主密钥，它被系统绑在当前电脑上。重装系统或换电脑前，先导出备份并记住口令，否则加密数据将无法恢复。</div>
        <label>备份口令（至少 8 位）</label><input class="ait-input" id="ait-k-pass" type="password">
        <div class="ait-row"><button class="ait-btn" id="ait-k-export">导出备份</button>
        <button class="ait-btn" id="ait-k-import">导入备份（恢复）</button></div>
        <label>备份内容（导出后出现在这里；导入时粘贴进来）</label>
        <textarea id="ait-k-data" placeholder="导出后请把这段内容存到安全的地方（如密码管理器）"></textarea>
        <div id="ait-k-msg"></div></div>
    </div>
  </div>`);
  bodyEl!.querySelectorAll("[data-reveal]").forEach((b) =>
    b.addEventListener("click", async () => {
      const id = (b as HTMLElement).dataset.reveal!;
      const out = bodyEl!.querySelector(`[data-secret="${CSS.escape(id)}"]`)!;
      try {
        const secret = await call<string>("vault_reveal_entry", { id });
        out.innerHTML = `<div class="ait-pre">${esc(secret)}</div><div class="ait-muted">已解密显示，注意周围环境；切换页面即消失。</div>`;
      } catch (e) { out.innerHTML = errBox(e); }
    })
  );
  bodyEl!.querySelectorAll("[data-vdel]").forEach((b) =>
    b.addEventListener("click", async () => {
      await call("vault_delete_entry", { id: (b as HTMLElement).dataset.vdel }).catch((e) => alert(String(e)));
      renderVault();
    })
  );
  bodyEl!.querySelector("#ait-k-export")!.addEventListener("click", async () => {
    const pass = bodyEl!.querySelector<HTMLInputElement>("#ait-k-pass")!.value;
    const msg = bodyEl!.querySelector("#ait-k-msg")!;
    try {
      const data = await call<string>("vault_export_master_key", { passphrase: pass });
      bodyEl!.querySelector<HTMLTextAreaElement>("#ait-k-data")!.value = data;
      msg.innerHTML = `<div class="ait-muted">已导出，请把上面整段内容存到安全的地方。</div>`;
    } catch (e) { msg.innerHTML = errBox(e); }
  });
  bodyEl!.querySelector("#ait-k-import")!.addEventListener("click", async () => {
    const pass = bodyEl!.querySelector<HTMLInputElement>("#ait-k-pass")!.value;
    const data = bodyEl!.querySelector<HTMLTextAreaElement>("#ait-k-data")!.value;
    const msg = bodyEl!.querySelector("#ait-k-msg")!;
    try {
      await call("vault_import_master_key", { backup: data, passphrase: pass });
      msg.innerHTML = `<div class="ait-muted">主密钥已恢复。</div>`;
      renderVault();
    } catch (e) { msg.innerHTML = errBox(e); }
  });
  bodyEl!.querySelector("#ait-v-add")!.addEventListener("click", async () => {
    const v = (id: string) => bodyEl!.querySelector<HTMLInputElement | HTMLSelectElement>(id)!.value;
    try {
      await call("vault_put_entry", {
        kind: v("#ait-v-kind"), label: v("#ait-v-title"), site: v("#ait-v-url"),
        username: v("#ait-v-user"), notes: v("#ait-v-notes"), secret: v("#ait-v-secret"),
      });
      renderVault();
    } catch (e) { alert(String(e)); }
  });
}

/* ---------- 搜索 ---------- */
async function renderSearch() {
  setBody(`<div class="ait-narrow">
    <label>关键词</label><input class="ait-input" id="ait-q" placeholder="搜对话内容或会话标题">
    <div class="ait-row"><button class="ait-btn primary" id="ait-q-local">搜群聊记录（本地）</button>
    <button class="ait-btn" id="ait-q-title">搜各号会话标题</button></div>
    <div id="ait-q-out" style="margin-top:10px"></div></div>`);
  const out = () => bodyEl!.querySelector("#ait-q-out")!;
  const kw = () => bodyEl!.querySelector<HTMLInputElement>("#ait-q")!.value.trim();
  const draw = (hits: SearchHit[]) => {
    out().innerHTML =
      hits
        .map(
          (h) => `<div class="ait-card"><div class="ait-row"><span class="t grow">${esc(h.kind === "group_message" ? h.title : h.accountAlias ?? "")}</span><span class="ait-muted">${fmtTime(h.createdAtMs)}</span></div>
          <div>${esc(h.kind === "group_message" ? h.snippet : h.title)}</div>
          ${h.accountAlias && h.kind === "group_message" ? `<div class="ait-muted">发送者：${esc(h.accountAlias)}</div>` : ""}
          ${h.threadUrl ? `<button class="ait-btn" data-open="${esc(h.threadUrl)}">打开会话</button>` : ""}</div>`
        )
        .join("") || `<div class="ait-muted">没有命中</div>`;
    out().querySelectorAll("[data-open]").forEach((b) =>
      b.addEventListener("click", () => invoke("open_external_url", { url: (b as HTMLElement).dataset.open }).catch(() => {}))
    );
  };
  bodyEl!.querySelector("#ait-q-local")!.addEventListener("click", async () => {
    out().innerHTML = `<div class="ait-muted">搜索中…</div>`;
    draw(await call<SearchHit[]>("search_conversations", { keyword: kw(), limit: 100 }).catch((e) => { out().innerHTML = errBox(e); return []; }));
  });
  bodyEl!.querySelector("#ait-q-title")!.addEventListener("click", async () => {
    out().innerHTML = `<div class="ait-muted">逐个账号搜索中…</div>`;
    draw(await call<SearchHit[]>("search_session_titles", { keyword: kw() }).catch((e) => { out().innerHTML = errBox(e); return []; }));
  });
}

/* ---------- 协议舞台 ---------- */
function stageMediaHtml(m: HistoryMsg): string {
  if (!m.media || !m.media.length) return "";
  return m.media
    .map((md) => {
      const isImg = md.kind === "image" || (md.mimeType || "").startsWith("image/");
      if (isImg && /^https?:\/\//.test(md.url)) {
        return `<img class="ait-media-img" src="${esc(md.url)}" alt="${esc(md.name || "图片")}">`;
      }
      if (/^https?:\/\//.test(md.url)) {
        return `<a class="ait-media-chip" href="#" data-open="${esc(md.url)}">📎 ${esc(md.name || md.kind || "附件")}</a>`;
      }
      if (md.localPath) {
        return `<span class="ait-media-chip">📎 ${esc(md.name || "本地文件")}（已存本机）</span>`;
      }
      if (md.textPreview) {
        return `<div class="ait-pre">${esc(md.textPreview.slice(0, 800))}</div>`;
      }
      return "";
    })
    .join("");
}

function drawStageMessages(box: HTMLElement) {
  box.innerHTML =
    stageMessages
      .map((m) => `<div class="ait-msg ${m.role === "user" ? "user" : "assistant"}">${esc(m.text)}${stageMediaHtml(m)}</div>`)
      .join("") || `<div class="ait-muted">暂无消息</div>`;
  box.querySelectorAll("[data-open]").forEach((el) =>
    el.addEventListener("click", (ev) => {
      ev.preventDefault();
      void call("open_external_url", { url: (el as HTMLElement).dataset.open }).catch(() => {});
    })
  );
  box.scrollTop = box.scrollHeight;
}

async function renderStage() {
  if (!fleet.length) fleet = await call<FleetAccount[]>("fleet_overview").catch(() => []);
  if (!stageAccount) {
    const m = fleet.find((a) => a.provider === "muse");
    if (m) stageAccount = m.uuid;
  }
  setBody(`<div class="ait-stage-grid">
    <div class="ait-stage-side">
      <div class="ait-card"><div class="t">会话（协议直连，不开网页）</div>
        <label>Muse 账号</label>
        <div class="ait-row"><select id="ait-st-acc" class="grow">${accountOptions(stageAccount, true)}</select>
        <button class="ait-btn" id="ait-st-sessions">会话列表</button></div>
        <label>会话</label>
        <select id="ait-st-sess"><option value="">＋ 新会话</option>
          ${sideChats.map((x) => `<option value="${esc(x.sessionId)}" ${x.sessionId === stageSession ? "selected" : ""}>${esc(x.title)}</option>`).join("")}
        </select>
        <div class="ait-row"><button class="ait-btn" id="ait-st-history">加载历史</button>
        <span class="ait-muted">历史与发送都走原生协议</span></div>
        <div id="ait-st-jobchip" style="margin-top:6px"></div>
      </div>
      <div id="ait-st-queue"></div>
      <div class="ait-card"><div class="t">一键轮换（换号接手）</div>
        <div class="ait-muted">把当前会话的岗位规矩、进度备忘和最近对话打包成交接包，投递给目标账号的新会话，对方复述确认后接手。</div>
        <div class="ait-row"><select id="ait-rot-acc" class="grow">${accountOptions("", true)}</select>
        <button class="ait-btn primary" id="ait-rot-go">打包并投递</button></div>
        <div id="ait-rot-out"></div></div>
      <div class="ait-card"><div class="t">对照查看（只读）</div>
        <div class="ait-row"><select id="ait-cmp-acc" class="grow">${accountOptions("", true)}</select>
        <button class="ait-btn" id="ait-cmp-load">会话列表</button></div>
        <select id="ait-cmp-sess"></select>
        <div class="ait-row"><button class="ait-btn" id="ait-cmp-history">加载对照历史</button></div>
        <div id="ait-cmp-msgs"></div></div>
    </div>
    <div class="ait-stage-main">
      <div id="ait-st-msgs"></div>
      <div id="ait-st-approval"></div>
      <div class="ait-row"><label style="margin:0">附件</label><input type="file" id="ait-st-files" multiple class="grow"><span class="ait-muted" id="ait-st-fnames"></span></div>
      <div class="ait-chatbox"><textarea id="ait-st-input" placeholder="输入消息，Enter 发送（Shift+Enter 换行）"></textarea>
      <button class="ait-btn primary" id="ait-st-send">发送</button></div>
    </div>
  </div>`);
  const msgsBox = bodyEl!.querySelector("#ait-st-msgs")! as HTMLElement;
  drawStageMessages(msgsBox);
  stageRedraw = () => drawStageMessages(msgsBox);
  ensureStageListener();
  const drawQueue = () => {
    const q = loadQueue().filter((x) => x.accountUuid === stageAccount);
    const box = bodyEl!.querySelector("#ait-st-queue");
    if (!box) return;
    box.innerHTML = q.length
      ? `<div class="ait-card"><div class="t">待发队列（${q.length}）</div>` +
        q.map((x, i) => `<div class="ait-row"><span class="grow">${esc(x.text.slice(0, 60))}</span><button class="ait-btn" data-resend="${i}">重发</button><button class="ait-btn danger" data-qdel="${i}">删</button></div>`).join("") +
        `</div>`
      : "";
    box.querySelectorAll("[data-resend]").forEach((b) =>
      b.addEventListener("click", async () => {
        const all = loadQueue();
        const mine = all.filter((x) => x.accountUuid === stageAccount);
        const item = mine[Number((b as HTMLElement).dataset.resend)];
        if (!item) return;
        try {
          const r = await call<StageResult>("stage_send", {
            accountKey: { providerId: "muse", uuid: stageAccount },
            sessionId: item.sessionId || null, text: item.text,
          });
          saveQueue(all.filter((x) => x !== item));
          if (item.sessionId === stageSession) {
            stageMessages.push({ role: "user", text: item.text, seq: null, messageId: null });
            if (r.text) stageMessages.push({ role: "assistant", text: r.text, seq: null, messageId: null });
            drawStageMessages(msgsBox);
          }
          drawQueue();
        } catch (e) { alert("重发失败：" + String(e)); }
      })
    );
    box.querySelectorAll("[data-qdel]").forEach((b) =>
      b.addEventListener("click", () => {
        const all = loadQueue();
        const mine = all.filter((x) => x.accountUuid === stageAccount);
        const item = mine[Number((b as HTMLElement).dataset.qdel)];
        if (item) saveQueue(all.filter((x) => x !== item));
        drawQueue();
      })
    );
  };
  drawQueue();
  const accSel = bodyEl!.querySelector<HTMLSelectElement>("#ait-st-acc")!;
  accSel.addEventListener("change", () => { stageAccount = accSel.value; sideChatAccount = stageAccount; });
  const sessSel = bodyEl!.querySelector<HTMLSelectElement>("#ait-st-sess")!;
  sessSel.addEventListener("change", async () => {
    stageSession = sessSel.value; stageMessages = []; drawStageMessages(msgsBox);
    stageJobCard = stageSession
      ? await call<JobCard>("job_card_get", { accountUuid: stageAccount, sessionId: stageSession }).catch(() => null)
      : null;
    const chip = bodyEl!.querySelector("#ait-st-jobchip");
    if (chip) chip.innerHTML = stageJobCard
      ? `<span class="ait-badge ok">岗位卡：${esc(stageJobCard.roleName)}</span> <span class="ait-muted">本会话第一条消息会自动带入岗位规矩与备忘</span>`
      : "";
  });
  bodyEl!.querySelector("#ait-st-sessions")!.addEventListener("click", async () => {
    sideChatAccount = stageAccount;
    sideChats = await call<SideChat[]>("list_account_side_chats", { accountKey: { providerId: "muse", uuid: stageAccount } }).catch((e) => { alert(String(e)); return sideChats; });
    renderStage();
  });
  const loadHistory = async () => {
    if (!stageSession) return alert("新会话暂无历史，先发一条消息吧");
    msgsBox.innerHTML = `<div class="ait-muted">加载中…</div>`;
    try {
      stageMessages = await call<HistoryMsg[]>("stage_fetch_history", {
        accountKey: { providerId: "muse", uuid: stageAccount }, sessionId: stageSession, limit: 60,
      });
      drawStageMessages(msgsBox);
    } catch (e) { msgsBox.innerHTML = errBox(e); }
  };
  bodyEl!.querySelector("#ait-st-history")!.addEventListener("click", loadHistory);
  const handleResult = (r: StageResult) => {
    const apBox = bodyEl!.querySelector("#ait-st-approval")!;
    if (r.status === "needs_approval" && r.approval) {
      stageApproval = r.approval;
      apBox.innerHTML = `<div class="ait-card"><div class="t">需要你审批</div><div>${esc(r.approval.summary)}</div>
        <div class="ait-row" style="margin-top:6px">${r.approval.options.map((o, i) => `<button class="ait-btn ${o.destructive ? "danger" : ""}" data-dec="${i}">${esc(o.label)}</button>`).join("")}</div></div>`;
      apBox.querySelectorAll("[data-dec]").forEach((b) =>
        b.addEventListener("click", async () => {
          const opt = stageApproval!.options[Number((b as HTMLElement).dataset.dec)];
          apBox.innerHTML = `<div class="ait-muted">已提交，等待继续…</div>`;
          try {
            const next = await call<StageResult>("stage_resolve_approval", {
              accountKey: { providerId: "muse", uuid: stageAccount },
              sessionId: stageSession || null, approval: stageApproval, decision: opt.decision,
            });
            stageApproval = null;
            handleResult(next);
          } catch (e) { apBox.innerHTML = errBox(e); }
        })
      );
    } else if (r.text || (r.media && r.media.length)) {
      const ph = stageMessages.find((x) => x.messageId === "__streaming__");
      if (ph) {
        ph.text = r.text || ph.text;
        ph.messageId = null;
        if (r.media && r.media.length) ph.media = r.media;
      } else {
        stageMessages.push({ role: "assistant", text: r.text || "", seq: null, messageId: null, media: r.media });
      }
      drawStageMessages(msgsBox);
    }
  };
  const rotBtn = bodyEl!.querySelector<HTMLButtonElement>("#ait-rot-go")!;
  rotBtn.addEventListener("click", async () => {
    const targetUuid = bodyEl!.querySelector<HTMLSelectElement>("#ait-rot-acc")!.value;
    const out = bodyEl!.querySelector("#ait-rot-out")!;
    if (!targetUuid) return alert("先选目标账号");
    if (targetUuid === stageAccount) return alert("目标账号不能是当前账号");
    rotBtn.disabled = true;
    out.innerHTML = `<div class="ait-muted">正在打包当前会话…</div>`;
    try {
      let msgs = stageMessages.filter((m) => m.messageId !== "__streaming__");
      if (!msgs.length && stageSession) {
        msgs = await call<HistoryMsg[]>("stage_fetch_history", {
          accountKey: { providerId: "muse", uuid: stageAccount }, sessionId: stageSession, limit: 40,
        });
      }
      const recent = msgs.slice(-10).map((m) => `${m.role === "user" ? "用户" : "Muse"}：${m.text.slice(0, 300)}`).join("\n");
      const card = stageJobCard;
      const pkg = await call<Handover>("handover_create", {
        title: (card?.roleName || "会话") + " · 轮换交接",
        fromAccountUuid: stageAccount, fromSessionId: stageSession || null, fromSessionTitle: null,
        roleName: card?.roleName || "",
        background: card?.rules || "",
        progress: [card?.progressMemo || "", recent ? "最近对话：\n" + recent : ""].filter(Boolean).join("\n\n"),
        outputs: "", nextSteps: "接手后先复述你对任务与进度的理解，确认无误再继续。",
      });
      out.innerHTML = `<div class="ait-muted">交接包已生成，正在投递…</div>`;
      const reply = await call<string>("handover_deliver", {
        packageId: pkg.id, targetKey: { providerId: "muse", uuid: targetUuid }, targetSessionId: null,
      });
      out.innerHTML = `<div class="ait-muted">已投递，接手账号回复：</div><div class="ait-pre">${esc(reply)}</div>`;
    } catch (e) {
      out.innerHTML = errBox(e);
    } finally {
      rotBtn.disabled = false;
    }
  });
  let cmpChats: SideChat[] = [];
  bodyEl!.querySelector("#ait-cmp-load")!.addEventListener("click", async () => {
    const acc = bodyEl!.querySelector<HTMLSelectElement>("#ait-cmp-acc")!.value;
    if (!acc) return alert("先选对照账号");
    try {
      cmpChats = await call<SideChat[]>("list_account_side_chats", { accountKey: { providerId: "muse", uuid: acc } });
      bodyEl!.querySelector("#ait-cmp-sess")!.innerHTML = cmpChats
        .map((x) => `<option value="${esc(x.sessionId)}">${esc(x.title)}</option>`)
        .join("");
    } catch (e) { alert(String(e)); }
  });
  bodyEl!.querySelector("#ait-cmp-history")!.addEventListener("click", async () => {
    const acc = bodyEl!.querySelector<HTMLSelectElement>("#ait-cmp-acc")!.value;
    const sid = bodyEl!.querySelector<HTMLSelectElement>("#ait-cmp-sess")!.value;
    const box = bodyEl!.querySelector("#ait-cmp-msgs")!;
    if (!acc || !sid) return alert("先选对照账号并加载会话列表");
    box.innerHTML = `<div class="ait-muted">加载中…</div>`;
    try {
      const hist = await call<HistoryMsg[]>("stage_fetch_history", {
        accountKey: { providerId: "muse", uuid: acc }, sessionId: sid, limit: 30,
      });
      box.innerHTML = hist
        .map((m) => `<div class="ait-msg ${m.role === "user" ? "user" : "assistant"}">${esc(m.text)}</div>`)
        .join("") || `<div class="ait-muted">暂无消息</div>`;
    } catch (e) { box.innerHTML = errBox(e); }
  });
  const fileInput = bodyEl!.querySelector<HTMLInputElement>("#ait-st-files")!;
  fileInput.addEventListener("change", () => {
    const names = Array.from(fileInput.files || []).map((f) => f.name).join("、");
    bodyEl!.querySelector("#ait-st-fnames")!.textContent = names;
  });
  const readAttachments = async () => {
    const files = Array.from(fileInput.files || []);
    const out: { name: string; mimeType: string; dataBase64: string; size: number }[] = [];
    for (const f of files) {
      const dataUrl: string = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("读取文件失败：" + f.name));
        r.readAsDataURL(f);
      });
      out.push({
        name: f.name,
        mimeType: f.type || "application/octet-stream",
        dataBase64: dataUrl.split(",")[1] || "",
        size: f.size,
      });
    }
    return out;
  };
  const doSend = async () => {
    const input = bodyEl!.querySelector<HTMLTextAreaElement>("#ait-st-input")!;
    const text = input.value.trim();
    if (!text && !(fileInput.files && fileInput.files.length)) return;
    input.value = "";
    stageMessages.push({ role: "user", text, seq: null, messageId: null });
    let sendText = text;
    const briefKey = stageAccount + "|" + (stageSession || "new");
    if (stageJobCard && !stageBriefed.has(briefKey)) {
      stageBriefed.add(briefKey);
      sendText = `【岗位卡】岗位：${stageJobCard.roleName}
规矩：
${stageJobCard.rules}
进度备忘：${stageJobCard.progressMemo}
【/岗位卡】请按以上岗位规矩工作。

${text}`;
    }
    drawStageMessages(msgsBox);
    stageMessages.push({ role: "assistant", text: "…", seq: null, messageId: "__streaming__" });
    drawStageMessages(msgsBox);
    const sendBtn = bodyEl!.querySelector<HTMLButtonElement>("#ait-st-send")!;
    sendBtn.disabled = true;
    try {
      const attachments = await readAttachments();
      fileInput.value = "";
      bodyEl!.querySelector("#ait-st-fnames")!.textContent = "";
      const r = await call<StageResult>("stage_send", {
        accountKey: { providerId: "muse", uuid: stageAccount },
        sessionId: stageSession || null, text: sendText, attachments,
      });
      handleResult(r);
    } catch (e) {
      const phIdx = stageMessages.findIndex((x) => x.messageId === "__streaming__");
      if (phIdx >= 0) stageMessages.splice(phIdx, 1);
      const q = loadQueue();
      q.push({ accountUuid: stageAccount, sessionId: stageSession, text, atMs: Date.now() });
      saveQueue(q);
      stageMessages.push({ role: "assistant", text: "发送失败，已存入待发队列，网络恢复后可一键重发。原因：" + String(e), seq: null, messageId: null });
      drawStageMessages(msgsBox);
      drawQueue();
    } finally { sendBtn.disabled = false; }
  };
  bodyEl!.querySelector("#ait-st-send")!.addEventListener("click", doSend);
  bodyEl!.querySelector<HTMLTextAreaElement>("#ait-st-input")!.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); void doSend(); }
  });
  // 从旁聊目录/岗位卡跳入时，自动带入会话与历史
  if (stageSession && sideChats.some((x) => x.sessionId === stageSession)) {
    sessSel.value = stageSession;
    sessSel.dispatchEvent(new Event("change"));
    void loadHistory();
  }
}

/* ---------- 设置 ---------- */
async function renderSettings() {
  const s = await call<MkSettings>("mk_settings_get").catch(() => null);
  if (!s) { setBody(`<div class="ait-err">读取设置失败</div>`); return; }
  setBody(`<div class="ait-narrow-sm">
    <div class="ait-card"><div class="t">AItogether 设置</div>
      <label class="ait-switch"><input type="checkbox" id="ait-s-dispatch" ${s.smartDispatchEnabled ? "checked" : ""}> 智能派活（指挥模式自动分活）</label>
      <label class="ait-switch"><input type="checkbox" id="ait-s-quota" ${s.autoSelectByQuotaEnabled ? "checked" : ""}> 按额度自动选号</label>
      <div class="ait-muted">这两项默认关：你的用法是一个号干一件具体的活。</div>
      <label>权限放行 · 例外账号 uuid（逗号分隔，这些号永不自动放行）</label>
      <textarea id="ait-s-exacc">${esc(s.autoApproveExemptAccounts.join(", "))}</textarea>
      <label>权限放行 · 例外站点（逗号分隔，如 github.com）</label>
      <textarea id="ait-s-exhost">${esc(s.autoApproveExemptHosts.join(", "))}</textarea>
      <label class="ait-switch"><input type="checkbox" id="ait-s-alert" ${s.quotaAlertEnabled ? "checked" : ""}> 额度 / Cookie 预警通知</label>
      <label>额度预警阈值（剩余 % 以下提醒）</label><input class="ait-input" id="ait-s-threshold" type="number" value="${s.quotaAlertThresholdPercent}">
      <label>Cookie 提前预警天数</label><input class="ait-input" id="ait-s-cookiedays" type="number" value="${s.cookieExpiryWarnDays}">
      <label class="ait-switch"><input type="checkbox" id="ait-s-gate" ${s.requireProxyBeforeLogin ? "checked" : ""}> 登录前必须绑代理（隔离要求：未登录的号没绑代理时拦下登录）</label>
      <button class="ait-btn primary" id="ait-s-save">保存设置</button></div></div>`);
  bodyEl!.querySelector("#ait-s-save")!.addEventListener("click", async () => {
    const split = (id: string) =>
      bodyEl!.querySelector<HTMLTextAreaElement>(id)!.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    const next: MkSettings = {
      smartDispatchEnabled: bodyEl!.querySelector<HTMLInputElement>("#ait-s-dispatch")!.checked,
      autoSelectByQuotaEnabled: bodyEl!.querySelector<HTMLInputElement>("#ait-s-quota")!.checked,
      autoApproveExemptAccounts: split("#ait-s-exacc"),
      autoApproveExemptHosts: split("#ait-s-exhost"),
      quotaAlertEnabled: bodyEl!.querySelector<HTMLInputElement>("#ait-s-alert")!.checked,
      quotaAlertThresholdPercent: Number(bodyEl!.querySelector<HTMLInputElement>("#ait-s-threshold")!.value) || 15,
      cookieExpiryWarnDays: Number(bodyEl!.querySelector<HTMLInputElement>("#ait-s-cookiedays")!.value) || 0,
      requireProxyBeforeLogin: bodyEl!.querySelector<HTMLInputElement>("#ait-s-gate")!.checked,
    };
    await call("mk_settings_update", { settings: next }).then(() => alert("设置已保存")).catch((e) => alert(String(e)));
  });
}

/* ---------- 视图骨架 ---------- */
const NAV: { group: string; items: [string, string][] }[] = [
  { group: "概览", items: [["fleet", "舰队总览"]] },
  { group: "工作", items: [["stage", "协议舞台"], ["side", "旁聊目录"]] },
  { group: "组织", items: [["job", "岗位卡"], ["handover", "交接包"]] },
  { group: "资源", items: [["shared", "共享库"], ["vault", "保险库"]] },
  { group: "工具", items: [["search", "跨号搜索"], ["settings", "设置"]] },
];
const RENDERERS: Record<string, () => void> = {
  fleet: renderFleet, stage: renderStage, side: renderSideChats, job: renderJob,
  handover: renderHandover, shared: renderShared, vault: renderVault,
  search: renderSearch, settings: renderSettings,
};
const TITLES: Record<string, string> = Object.fromEntries(NAV.flatMap((g) => g.items));

const ICONS: Record<string, string> = {
  fleet: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`,
  stage: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  job: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M5.6 17c.7-1.8 1.9-2.7 3.4-2.7s2.7.9 3.4 2.7"/><path d="M15.5 9.5H18M15.5 13H18"/></svg>`,
  handover: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4L3 8l4 4"/><path d="M3 8h13"/><path d="M17 20l4-4-4-4"/><path d="M21 16H8"/></svg>`,
  shared: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
};
const RAIL_SHORTCUTS: [string, string][] = [
  ["fleet", "舰队总览"], ["stage", "协议舞台"], ["job", "岗位卡"], ["handover", "交接包"], ["shared", "共享库"],
];

function switchTab(id: string) {
  currentTab = id;
  view!.querySelectorAll(".ait-nav-item").forEach((t) =>
    t.classList.toggle("on", (t as HTMLElement).dataset.tab === id)
  );
  const title = view!.querySelector("#ait-view-title");
  if (title) title.textContent = TITLES[id] ?? "";
  const fn = RENDERERS[id];
  if (fn) void fn();
}

function openView(id?: string) {
  if (!view) return;
  view.hidden = false;
  switchTab(id ?? currentTab);
}

function injectRailButtons() {
  const nav = document.querySelector(".wx-rail.wx-left-rail .wx-rail-nav");
  if (!nav || nav.querySelector(".ait-rail-sep")) return;
  const sep = document.createElement("div");
  sep.className = "ait-rail-sep";
  sep.textContent = "AIT";
  nav.appendChild(sep);
  for (const [id, name] of RAIL_SHORTCUTS) {
    const b = document.createElement("button");
    b.className = "wx-rail-btn ait-rail-btn";
    b.type = "button";
    b.title = `AItogether · ${name}`;
    b.innerHTML = `<span class="wx-rail-icon">${ICONS[id] ?? ""}</span>`;
    b.addEventListener("click", () => openView(id));
    nav.appendChild(b);
  }
}

export function initAitogetherPanel() {
  if (document.querySelector(".ait-launcher")) return;
  const launcher = document.createElement("button");
  launcher.className = "ait-launcher";
  launcher.textContent = "AItogether";
  document.body.appendChild(launcher);
  view = document.createElement("div");
  view.className = "ait-view";
  view.hidden = true;
  view.innerHTML = `
    <aside class="ait-side">
      <div class="ait-side-brand">AItogether</div>
      ${NAV.map((g) => `<div class="ait-nav-group">${esc(g.group)}</div>` +
        g.items.map(([id, name]) => `<button class="ait-nav-item" data-tab="${id}">${name}</button>`).join("")).join("")}
      <div class="ait-side-foot"><span>主题</span>
        <select id="ait-theme">${THEMES.map((t) => `<option value="${t.id}">${t.name}</option>`).join("")}</select></div>
    </aside>
    <main class="ait-main">
      <div class="ait-main-head"><h2 id="ait-view-title"></h2>
        <button class="ait-close">← 返回账号界面</button></div>
      <div class="ait-body"></div>
    </main>`;
  document.body.appendChild(view);
  bodyEl = view.querySelector(".ait-body");
  const themeSel = view.querySelector<HTMLSelectElement>("#ait-theme")!;
  themeSel.value = getStoredTheme();
  themeSel.addEventListener("change", () => applyTheme(themeSel.value));
  view.querySelector(".ait-close")!.addEventListener("click", () => (view!.hidden = true));
  view.querySelectorAll(".ait-nav-item").forEach((t) =>
    t.addEventListener("click", () => switchTab((t as HTMLElement).dataset.tab!))
  );
  launcher.addEventListener("click", () => {
    if (view!.hidden) openView();
    else view!.hidden = true;
  });
  injectRailButtons();
  new MutationObserver(() => injectRailButtons()).observe(document.body, { childList: true, subtree: true });
  // 启动即进入 AItogether 主页（舰队总览）：我们的界面是主场，
  // 原版外壳退为「打开账号」进入的网页版聊天与备用入口（顶栏「返回账号界面」随时可达）。
  setTimeout(() => {
    try { openView("fleet"); } catch { /* 后端未就绪时不阻塞原界面 */ }
    setTimeout(() => {
      if (view && !view.hidden && currentTab === "fleet" && bodyEl?.querySelector(".ait-err")) {
        void renderFleet();
      }
    }, 1800);
  }, 400);
  // Alt+1..9 快速切号（按舰队列表顺序）
  document.addEventListener("keydown", async (ev) => {
    if (!ev.altKey || !/^[1-9]$/.test(ev.key)) return;
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (!fleet.length) fleet = await call<FleetAccount[]>("fleet_overview").catch(() => []);
    const acc = fleet[Number(ev.key) - 1];
    if (!acc) return;
    ev.preventDefault();
    await call("switch_account", { providerId: acc.provider, uuid: acc.uuid }).catch(() => {});
  });
}
