import { memo, useEffect, useRef } from "react";
import "./goal-flow-card.css";

const DURATION = 46;

const ICON_PAUSE =
  '<svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor"><rect x="1.5" y="1" width="3" height="10" rx="1"/><rect x="7.5" y="1" width="3" height="10" rx="1"/></svg>';
const ICON_PLAY =
  '<svg width="11" height="12" viewBox="0 0 12 14" fill="currentColor"><path d="M1 1.2v11.6a.6.6 0 0 0 .93.5l9.1-5.8a.6.6 0 0 0 0-1L1.93.7A.6.6 0 0 0 1 1.2z"/></svg>';
const ICON_REPLAY =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';

const PLAN_STEPS: [string, string, string][] = [
  ["01", "账号定位与选题", "第 1 周"],
  ["02", "短视频脚本 ×8 并发布", "第 1–3 周"],
  ["03", "晚间直播排期与执行", "第 2–4 周"],
  ["04", "每周数据复盘与调整", "全程"],
];

const PLAN_BUDGET: [string, string][] = [
  ["投流推广", "¥900"],
  ["道具与样品", "¥500"],
  ["剪辑软件", "¥200"],
  ["机动", "¥200"],
];

function fmtTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest < 10 ? "0" : ""}${rest}`;
}

function node(tag: string, className: string, text?: string): HTMLElement {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

type Workbench = {
  root: HTMLElement;
  roster: HTMLElement;
  scriptSec: HTMLElement;
  scriptLog: HTMLElement;
  editSec: HTMLElement;
  editLog: HTMLElement;
  bar: HTMLElement;
  pct: HTMLElement;
  spent: HTMLElement;
};

/**
 * The goal home's empty state: a 46-second looping film in five acts (align → plan & budget →
 * open the project and recruit → bots work → report back). Everything is driven imperatively
 * from one clock so pausing, replaying and seeking rebuild the exact same frame.
 */
export const GoalFlowCard = memo(function GoalFlowCard() {
  const sceneRef = useRef<HTMLDivElement>(null);
  const colheadRef = useRef<HTMLDivElement>(null);
  const kickRef = useRef<HTMLSpanElement>(null);
  const bossRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const artRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLSpanElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const replayRef = useRef<HTMLButtonElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const scene = sceneRef.current;
    const colhead = colheadRef.current;
    const kick = kickRef.current;
    const boss = bossRef.current;
    const group = groupRef.current;
    const art = artRef.current;
    const noteEl = noteRef.current;
    const toggleBtn = toggleRef.current;
    const replayBtn = replayRef.current;
    const track = trackRef.current;
    const fill = fillRef.current;
    const timeEl = timeRef.current;
    if (
      !scene ||
      !colhead ||
      !kick ||
      !boss ||
      !group ||
      !art ||
      !noteEl ||
      !toggleBtn ||
      !replayBtn ||
      !track ||
      !fill ||
      !timeEl
    )
      return;

    let noteTimer: number | undefined;
    let kickTimer: number | undefined;
    let flashTimer: number | undefined;
    let typingEl: HTMLElement | null = null;
    let paused = false;
    let wb: Workbench | null = null;

    function note(text: string) {
      noteEl!.classList.add("gf-hide");
      window.clearTimeout(noteTimer);
      noteTimer = window.setTimeout(() => {
        noteEl!.textContent = text;
        noteEl!.classList.remove("gf-hide");
      }, 170);
    }

    /* ---------- left column: the two conversations ---------- */

    function addMsg(box: HTMLElement, kind: string, label: string, text: string) {
      const row = node("div", `gf-msg gf-${kind}`);
      row.append(node("div", "gf-who", label), node("div", "gf-say", text));
      box.append(row);
    }

    function addSys(box: HTMLElement, text: string) {
      box.append(node("div", "gf-sys", text));
    }

    function typingOn(box: HTMLElement) {
      typingOff();
      const row = node("div", "gf-msg gf-ceo gf-typing");
      const who = node("div", "gf-who", "CEO");
      const dots = node("div", "gf-dots");
      dots.append(node("i", ""), node("i", ""), node("i", ""));
      row.append(who, dots);
      box.append(row);
      typingEl = row;
    }

    function typingOff() {
      typingEl?.remove();
      typingEl = null;
    }

    function switchLeft(which: "boss" | "group") {
      window.clearTimeout(kickTimer);
      window.clearTimeout(flashTimer);
      kick!.classList.add("gf-swap");
      colhead!.classList.add("gf-switch");
      flashTimer = window.setTimeout(() => colhead!.classList.remove("gf-switch"), 1400);
      kickTimer = window.setTimeout(() => {
        kick!.textContent = which === "boss" ? "对话" : "项目群";
        kick!.classList.remove("gf-swap");
      }, 170);
      boss!.classList.toggle("gf-away", which !== "boss");
      group!.classList.toggle("gf-away", which !== "group");
    }

    /* ---------- right column: placeholder / plan / workbench ---------- */

    function placeholder() {
      art!.replaceChildren();
      const ph = node("div", "gf-ph");
      ph.append(
        node("div", "gf-ph-k", "等待对齐"),
        node("div", "gf-ph-t", "对齐之后，CEO 会把实施方案和预算写在这里。"),
      );
      const line = node("div", "gf-ph-line");
      ph.append(line);
      art!.append(ph);
      wb = null;
    }

    function buildDoc(): HTMLElement {
      const doc = node("div", "gf-doc");
      const head = node("div", "gf-doc-kick");
      const time = node("time", "", "草案 01");
      head.append(node("span", "", "实施方案"), time);
      doc.append(head, node("h4", "", "直播间涨粉 · 一个月到 1 万粉"));

      const steps = node("ol", "gf-steps");
      PLAN_STEPS.forEach(([no, title, due], index) => {
        const li = node("li", "");
        li.style.animationDelay = `${0.05 + index * 0.08}s`;
        li.append(
          node("span", "gf-sn", no),
          node("span", "gf-st", title),
          node("span", "gf-sd", due),
        );
        steps.append(li);
      });
      doc.append(steps);

      const budget = node("div", "gf-budget");
      const budgetHead = node("div", "gf-budget-h");
      budgetHead.append(node("span", "", "预算估算"), node("span", "", "CEO 提出"));
      const list = node("ul", "");
      PLAN_BUDGET.forEach(([label, amount], index) => {
        const li = node("li", "");
        li.style.animationDelay = `${0.42 + index * 0.07}s`;
        li.append(node("span", "", label), node("b", "", amount));
        list.append(li);
      });
      const total = node("div", "gf-budget-t");
      total.append(
        node("span", "", "合计"),
        node("em", "", "预估，可调整"),
        node("b", "", "¥1,800"),
      );
      budget.append(budgetHead, list, total);
      doc.append(budget);

      const act = node("div", "gf-doc-act");
      const ok = node("button", "gf-doc-ok", "确认并开项目") as HTMLButtonElement;
      ok.type = "button";
      act.append(ok);
      doc.append(act);
      return doc;
    }

    function tapOk() {
      art!.querySelector(".gf-doc-ok")?.classList.add("gf-tap");
    }

    function okDone() {
      const button = art!.querySelector(".gf-doc-ok");
      if (!button) return;
      button.classList.remove("gf-tap");
      button.classList.add("gf-done");
      button.textContent = "已确认 ✓";
      const doc = art!.querySelector(".gf-doc");
      doc?.append(node("span", "gf-stamp", "已确认"));
    }

    function buildWb(): Workbench {
      const root = node("div", "gf-wb");
      const head = node("div", "gf-doc-kick");
      head.append(node("span", "", "项目群 · 工作台"), node("time", "", "直播间涨粉"));
      const roster = node("div", "gf-roster");
      roster.append(node("div", "gf-empty-hint", "群里还没有 Bot —— CEO 招一个才会进来"));
      const scriptSec = node("div", "gf-wb-sec", "脚本 Bot");
      scriptSec.append(node("span", "gf-wb-sub", "写脚本"));
      const scriptLog = node("div", "gf-log");
      const editSec = node("div", "gf-wb-sec", "剪辑 Bot");
      editSec.append(node("span", "gf-wb-sub", "剪片子"));
      const editLog = node("div", "gf-log");
      scriptSec.hidden = true;
      editSec.hidden = true;
      const bar = node("div", "gf-bar");
      const barFill = node("i", "");
      bar.append(barFill);
      const stats = node("div", "gf-stats");
      const pct = node("span", "", "进度 0%");
      const spent = node("span", "", "花费 ¥0 / ¥1,800");
      stats.append(pct, spent);
      root.append(head, roster, scriptSec, scriptLog, editSec, editLog, bar, stats);
      return {
        root,
        roster,
        scriptSec,
        scriptLog,
        editSec,
        editLog,
        bar: barFill,
        pct,
        spent,
      };
    }

    function showSlot() {
      if (!wb) return;
      wb.roster.querySelector(".gf-rl-slot")?.remove();
      const slot = node("div", "gf-rl-slot");
      slot.append(node("span", "gf-tok", "+"), node("span", "", "招募中…"));
      wb.roster.append(slot);
    }

    function landBot(name: string, skills: string, initial: string) {
      if (!wb) return;
      wb.roster.querySelector(".gf-rl-slot")?.remove();
      wb.roster.querySelector(".gf-empty-hint")?.remove();
      const row = node("div", "gf-rl gf-land");
      const token = node("span", "gf-tok gf-hop", initial);
      const label = node("b", "", name);
      const skill = node("span", "gf-sk", skills);
      const state = node("i", "", "在干");
      row.append(token, label, skill, state);
      wb.roster.append(row);
    }

    function logRow(box: HTMLElement, action: string, outcome: string) {
      const row = node("div", "gf-lg");
      row.append(
        node("span", "gf-n", "✓"),
        node("span", "gf-a", action),
        node("span", "gf-o", outcome),
      );
      box.append(row);
    }

    function tick(pct: number, spentValue: number) {
      if (!wb) return;
      wb.bar.style.width = `${pct}%`;
      wb.pct.textContent = `进度 ${pct}%`;
      wb.spent.textContent = `花费 ¥${spentValue} / ¥1,800`;
    }

    function stampOn(text: string) {
      wb?.root.append(node("span", "gf-stamp", text));
    }

    /* ---------- the 46-second timeline ---------- */

    const cues: [number, () => void][] = [
      // Act 1: aligning on the goal only (no money talk yet)
      [0.3, () => note("第一轮只对齐目标：做成什么、现在在哪、有什么条件 —— 预算这时候先不谈。")],
      [0.6, () => addMsg(boss!, "you", "你", "我想做个带货账号，一个月做到 1 万粉。")],
      [3.0, () => typingOn(boss!)],
      [4.4, () => {
        typingOff();
        addMsg(boss!, "ceo", "CEO", "好。先对齐目标：账号现在什么状态？有什么资源？");
      }],
      [7.0, () => addMsg(boss!, "you", "你", "发过十几条视频，300 粉，几乎没播放；有女装货源，晚上能播。")],
      [9.6, () => typingOn(boss!)],
      [11.0, () => {
        typingOff();
        addMsg(boss!, "ceo", "CEO", "目标清楚了：1 个月 1 万粉。我去出实施方案，预算一并估给你。");
      }],
      // Act 2: plan and budget, waiting for the boss to confirm
      [13.4, () => note("目标对齐之后，CEO 才去筹划：先写实施方案，再把预算估出来，等你确认。")],
      [13.6, () => art!.replaceChildren(buildDoc())],
      [16.2, () => tapOk()],
      [16.7, () => okDone()],
      [17.8, () => addMsg(boss!, "you", "你", "确认，开项目。")],
      // Act 3: project group opens, CEO recruits and assigns
      [19.0, () => {
        note("确认之后 CEO 才建项目群、在群里招人：先招一个写脚本的，缺剪辑才补。");
        switchLeft("group");
        wb = buildWb();
        art!.replaceChildren(wb.root);
        addSys(group!, "CEO 创建了项目群「直播间涨粉」，并邀请了你");
      }],
      [20.6, () => addMsg(group!, "ceo", "CEO", "招一个写脚本的 Bot。")],
      [21.2, () => showSlot()],
      [21.8, () => {
        landBot("脚本 Bot", "热点检索 · 脚本撰写", "脚");
        addSys(group!, "脚本 Bot 加入了群聊");
      }],
      [23.0, () => addMsg(group!, "ceo", "CEO → 脚本 Bot", "出 8 条 30 秒脚本：通勤穿搭。")],
      [23.7, () => addMsg(group!, "bot", "脚本 Bot → CEO", "收到。先翻爆款，再定选题。")],
      [24.5, () => {
        if (wb) wb.scriptSec.hidden = false;
      }],
      // Act 4: the bot does its own work
      [24.9, () => wb && logRow(wb.scriptLog, "翻近 30 天同类爆款", "42 条")],
      [25.3, () => tick(25, 420)],
      [26.1, () => wb && logRow(wb.scriptLog, "归成选题，排优先级", "3 个选题")],
      [27.1, () => {
        if (wb) logRow(wb.scriptLog, "写脚本，每条 30 秒", "8 篇");
        tick(50, 760);
      }],
      [28.5, () => wb && logRow(wb.scriptLog, "自检：钩子、节奏、标题", "改掉 2 处")],
      [29.3, () => note("Bot 自己拆步骤、调能力、交产物：先摸爆款，再定选题，再写稿自检。")],
      [30.0, () => addMsg(group!, "bot", "脚本 Bot → CEO", "8 条写完了：3 个选题，8 个开头钩子。")],
      [31.4, () => addMsg(group!, "ceo", "CEO → 脚本 Bot", "验收通过，第 5 条开头再直接点。")],
      [32.4, () => addMsg(group!, "ceo", "CEO", "再招个剪辑的 Bot；数据我盯。")],
      [33.0, () => showSlot()],
      [33.6, () => {
        landBot("剪辑 Bot", "粗剪 · 字幕 · 封面", "剪");
        addSys(group!, "剪辑 Bot 加入了群聊");
        if (wb) wb.editSec.hidden = false;
      }],
      [34.4, () => {
        if (wb) logRow(wb.editLog, "按脚本剪竖版", "3 条");
        tick(75, 1180);
      }],
      [35.6, () => wb && logRow(wb.editLog, "加字幕 + 封面", "各 3 份")],
      [36.8, () => {
        if (wb) logRow(wb.editLog, "发布，盯前 6 小时数据", "播放 1.2 万");
        tick(100, 1620);
      }],
      [37.6, () => addMsg(group!, "bot", "剪辑 Bot → CEO", "3 条已发，播放起来了。")],
      // Act 5: the CEO reports back to the boss
      [38.6, () => note("Bot 交回结果，CEO 验收；缺谁招谁，数据 CEO 自己盯。")],
      [39.4, () => switchLeft("boss")],
      [39.8, () => typingOn(boss!)],
      [40.9, () => {
        typingOff();
        addMsg(boss!, "ceo", "CEO", "本周：涨粉 1,240，花费 ¥1,620 / ¥1,800。下周排期已排好。");
      }],
      [42.1, () => {
        stampOn("目标达成");
        note("做完的交回 CEO 验收，CEO 再来向你汇报 —— 你只在开头和结尾出现。");
      }],
    ];

    let elapsed = 0;
    let cueIndex = 0;
    let lastTs: number | null = null;
    let rafId = 0;

    function softReset() {
      boss!.replaceChildren();
      group!.replaceChildren();
      boss!.classList.remove("gf-away");
      group!.classList.add("gf-away");
      kick!.classList.remove("gf-swap");
      colhead!.classList.remove("gf-switch");
      kick!.textContent = "对话";
      typingOff();
      placeholder();
      noteEl!.textContent = "";
      noteEl!.classList.remove("gf-hide");
      window.clearTimeout(noteTimer);
      window.clearTimeout(kickTimer);
      window.clearTimeout(flashTimer);
      fill!.style.width = "0%";
      timeEl!.textContent = `0:00 / ${fmtTime(DURATION)}`;
    }

    function runCue(index: number) {
      try {
        cues[index]![1]();
      } catch {
        // One broken cue must never stop the loop.
      }
    }

    function frame(ts: number) {
      if (lastTs === null) lastTs = ts;
      let dt = (ts - lastTs) / 1000;
      lastTs = ts;
      if (dt > 0.25) dt = 0.25;
      if (!paused) {
        elapsed += dt;
        if (elapsed >= DURATION) {
          softReset();
          elapsed = 0;
          cueIndex = 0;
        }
        while (cueIndex < cues.length && cues[cueIndex]![0] <= elapsed) {
          runCue(cueIndex);
          cueIndex += 1;
        }
        fill!.style.width = `${Math.min(100, (elapsed / DURATION) * 100)}%`;
        timeEl!.textContent = `${fmtTime(elapsed)} / ${fmtTime(DURATION)}`;
      }
      rafId = requestAnimationFrame(frame);
    }

    function start() {
      softReset();
      elapsed = 0;
      cueIndex = 0;
      lastTs = null;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(frame);
    }

    function setPaused(next: boolean) {
      paused = next;
      scene!.classList.toggle("gf-paused", paused);
      toggleBtn!.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
      toggleBtn!.setAttribute("aria-label", paused ? "播放" : "暂停");
    }

    function onToggle() {
      setPaused(!paused);
    }

    function onReplay() {
      if (paused) setPaused(false);
      start();
    }

    function onTrackClick(event: MouseEvent) {
      const rect = track!.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      const target = ratio * DURATION;
      softReset();
      elapsed = target;
      cueIndex = 0;
      while (cueIndex < cues.length && cues[cueIndex]![0] <= target) {
        runCue(cueIndex);
        cueIndex += 1;
      }
      fill!.style.width = `${(target / DURATION) * 100}%`;
      timeEl!.textContent = `${fmtTime(target)} / ${fmtTime(DURATION)}`;
      if (paused) setPaused(false);
    }

    replayBtn!.innerHTML = ICON_REPLAY;
    toggleBtn!.innerHTML = ICON_PAUSE;
    toggleBtn!.setAttribute("aria-label", "暂停");
    toggleBtn!.addEventListener("click", onToggle);
    replayBtn!.addEventListener("click", onReplay);
    track!.addEventListener("click", onTrackClick);
    start();

    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(noteTimer);
      window.clearTimeout(kickTimer);
      window.clearTimeout(flashTimer);
      toggleBtn!.removeEventListener("click", onToggle);
      replayBtn!.removeEventListener("click", onReplay);
      track!.removeEventListener("click", onTrackClick);
    };
  }, []);

  return (
    <article className="gf-card" data-testid="goal-flow-card">
      <div className="gf-head">
        <h3>目标驱动 Bot，让 Bot 从被动转为主动</h3>
        <p className="gf-lead">
          你是老板：只跟 CEO 说话，把目标说清楚就行。CEO 先和你对齐目标、给出方案和预算，再去招
          Bot、派活、验收，最后向你汇报；Bot 只对 CEO 负责，不用你一条条催。
        </p>
      </div>
      <div className="gf-scene" ref={sceneRef}>
        <div className="gf-scene-body">
          <div className="gf-col">
            <div className="gf-colhead" ref={colheadRef}>
              <span className="gf-kick" ref={kickRef} />
            </div>
            <div className="gf-viewport">
              <div className="gf-threads">
                <div className="gf-thread gf-boss" ref={bossRef} />
                <div className="gf-thread gf-group gf-away" ref={groupRef} />
              </div>
            </div>
          </div>
          <div className="gf-col">
            <div className="gf-colhead">
              <span>产出</span>
            </div>
            <div className="gf-art" ref={artRef} />
          </div>
        </div>
        <div className="gf-narr">
          <span className="gf-nn">旁白</span>
          <span className="gf-note" ref={noteRef} />
        </div>
        <div className="gf-player">
          <button className="gf-pbtn" ref={toggleRef} type="button" aria-label="暂停" />
          <button className="gf-pbtn" ref={replayRef} type="button" aria-label="从头重播" />
          <div className="gf-ptrack" ref={trackRef}>
            <div className="gf-pfill" ref={fillRef}>
              <span className="gf-phead" />
            </div>
          </div>
          <span className="gf-ptime" ref={timeRef}>
            0:00 / 0:46
          </span>
        </div>
      </div>
      <div className="gf-foot">
        你只管两件事：<b>说出目标</b>，在方案上点<b>「确认」</b>。招人、派活、盯进度、来汇报，都是
        CEO 的事。
      </div>
    </article>
  );
});
