import React, { useState, useEffect } from "react";
import {
  Download,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  RotateCw,
} from "lucide-react";
import { api } from "./api";
import { clock } from "./data";
import { useHub, Heading, LogTable } from "./main";
import { Notices } from "./health.jsx";

const periods = {
  today: "今天",
  yesterday: "昨天",
  week: "近 7 天",
  month: "近 30 天",
};
function range(period) {
  const now = new Date(),
    start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(
    start.getDate() - { today: 0, yesterday: 1, week: 6, month: 29 }[period],
  );
  const end = new Date(now);
  end.setHours(period === "yesterday" ? 0 : 24, 0, 0, 0);
  const dates = [];
  for (const t = new Date(start); t < end;) {
    dates.push(+t);
    if (period === "today" || period === "yesterday") t.setTime(+t + 3600000);
    else t.setDate(t.getDate() + 1);
  }
  return [...dates, +end];
}

function useReport(path) {
  const { db } = useHub(),
    [result, set] = useState({}),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    // 快速输入时合并查询，旧请求的返回不能覆盖当前筛选。
    const timer = setTimeout(
      () =>
        api("v1/" + path)
          .then((data) => {
            if (active) set({ data, path });
          })
          .catch((e) => {
            if (active) set({ error: e.message, path });
          }),
      180,
    );
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [db, path, attempt]);
  return [result.path === path ? result : {}, () => retry((n) => n + 1)];
}
function Loading({ error, retry }) {
  return (
    <div className="panel empty" role="status">
      {error ? (
        <>
          {error}{" "}
          <button className="link" onClick={retry}>
            重试
          </button>
        </>
      ) : (
        "正在读取记录…"
      )}
    </div>
  );
}
const count = (n) => n.toLocaleString("zh-CN");
function Trend({ dates, data }) {
  const series = dates.slice(0, -1).map((time, i) => {
    const row = data.series?.find((x) => x.bucket === i + 1);
    return { time, n: row?.n || 0, errors: row?.errors || 0 };
  });
  const [hover, inspect] = useState(null);
  const peak = Math.max(1, ...series.map((x) => x.n)),
    unit = dates[1] - dates[0] <= 3600000 ? "hour" : "day";
  const label = (time) =>
    unit === "hour" ? clock(time).slice(11, 16) : clock(time).slice(5, 10);
  const current = series[hover];
  return (
    <section className="panel trend">
      <div className="insightTitle">
        <h2>调用趋势</h2>
        <span className="legend">
          {current && <b>{label(current.time)}</b>}
          <i />
          成功{" "}
          {count((current || { n: data.total }).n - (current || data).errors)}
          <i />
          失败 {count((current || data).errors)}
        </span>
      </div>
      <div className="plot" onMouseLeave={() => inspect(null)}>
        <div className="axis">
          <span>{count(peak)}</span>
          <span>0</span>
        </div>
        {series.map(({ time, n, errors }, i) => (
          <button
            key={time}
            onMouseEnter={() => inspect(i)}
            onFocus={() => inspect(i)}
            onBlur={() => inspect(null)}
            aria-label={
              label(time) + " 成功 " + (n - errors) + " 失败 " + errors
            }
          >
            <i
              style={{
                height: errors ? Math.max(1, (errors / peak) * 100) + "%" : 0,
              }}
            />
            <i style={{ height: ((n - errors) / peak) * 100 + "%" }} />
            {i % Math.ceil(series.length / 6) === 0 && (
              <small>{label(time)}</small>
            )}
          </button>
        ))}
        {!data.total && <span className="noTrend">这段时间暂无调用</span>}
      </div>
    </section>
  );
}
function SystemUsage({ system }) {
  const gb = (n) => (n / 1073741824).toFixed(1) + " GB";
  return (
    <div className="hostStats">
      <strong>网关运行环境</strong>
      <span>1 分钟平均负载 {system.load.toFixed(2)}</span>
      <span>
        空闲内存 {gb(system.free)} / {gb(system.total)}
      </span>
      {system.disk && (
        <span>
          存储可用 {gb(system.disk.free)} / {gb(system.disk.total)}
        </span>
      )}
    </div>
  );
}
export function Insights() {
  const { db, go } = useHub(),
    [period, choose] = useState("today");
  const dates = range(period);
  const [{ data, error }, retry] = useReport(
    "overview?bounds=" + dates.join(","),
  );
  return (
    <>
      <Heading title="概览" sub={db.workspace + " · 按浏览器本地时间统计"}>
        <div className="period">
          {Object.entries(periods).map(([k, v]) => (
            <button
              key={k}
              aria-pressed={k === period}
              onClick={() => choose(k)}
            >
              {v}
            </button>
          ))}
        </div>
      </Heading>
      <Notices compact />
      {!data ? (
        <Loading error={error} retry={retry} />
      ) : (
        <>
          <div className="kpis panel">
            {[
              ["调用次数", count(data.total), "含控制台试调"],
              [
                "成功率",
                data.total
                  ? (((data.total - data.errors) * 100) / data.total).toFixed(
                      1,
                    ) + "%"
                  : "—",
                "失败 " + count(data.errors) + " 次",
              ],
              [
                "平均耗时",
                data.average === null ? "—" : count(data.average) + " ms",
                data.p95 === null ? "P95 —" : "P95 " + count(data.p95) + " ms",
              ],
              ["活跃 Agent", count(data.active), "仅统计令牌调用"],
            ].map(([label, n, hint]) => (
              <div key={label}>
                <span>{label}</span>
                <strong>{n}</strong>
                <small>{hint}</small>
              </div>
            ))}
          </div>
          <Trend key={period} dates={dates} data={data} />
          <div className="ranks">
            {[
              ["service", "MCP 服务"],
              ["tool", "工具"],
              ["agent", "外部 Agent"],
            ].map(([kind, title]) => {
              const top = (data.ranks || []).filter((x) => x.kind === kind);
              return (
                <section className="panel" key={kind}>
                  <div className="insightTitle">
                    <h3>{title}</h3>
                    <small>调用前五</small>
                  </div>
                  {top.map(({ name, n }, i) => (
                    <div key={i} className="rank">
                      <span title={name}>{name}</span>
                      <b>{count(n)}</b>
                      <i style={{ width: (n / top[0].n) * 100 + "%" }} />
                    </div>
                  ))}
                  {!top.length && <p>暂无调用</p>}
                </section>
              );
            })}
          </div>
          <SystemUsage system={data.system} />
        </>
      )}
      <div className="sectionTitle">
        <h2>工作区</h2>
        <button className="link" onClick={() => go("health")}>
          健康检查 <ArrowRight size={15} />
        </button>
      </div>
    </>
  );
}

export const approvalName = (l) =>
  ({
    pending: "待确认",
    succeeded: "已执行",
    rejected: "已拒绝",
    expired: "已过期",
    failed: "执行失败",
    running: "执行中",
    unknown: "结果未知",
  })[l.approval] || (l.requestId ? "无审批记录" : "");
export const sourceName = (l) =>
  l.agentId ? "Agent" : l.source === "console" ? "控制台" : "历史记录";
function download(rows) {
  const lines = [
    [
      "时间",
      "调用 ID",
      "来源",
      "Agent",
      "服务",
      "环境",
      "工具",
      "版本",
      "调用结果",
      "耗时(ms)",
      "错误",
      "审批 ID",
      "审批状态",
    ],
    ...rows.map((l) => [
      clock(l.time),
      l.id,
      sourceName(l),
      l.agent,
      l.service,
      l.environment,
      l.tool,
      l.version,
      l.error ? "失败" : "成功",
      l.ms,
      l.error,
      l.requestId,
      approvalName(l),
    ]),
  ];
  // 导出当前可见记录，避免用户定义的名称被电子表格解释成公式。
  const csv = lines
    .map((line) =>
      line
        .map((v) => {
          const s = String(v ?? "").replace(/[\r\n\t]/g, " ");
          return (
            '"' +
            (/^\s*[=+\-@]/.test(s) ? "'" : "") +
            s.replaceAll('"', '""') +
            '"'
          );
        })
        .join(","),
    )
    .join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }),
  );
  a.download = "relayhub-calls.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const initial = {
  q: "",
  period: "all",
  status: "all",
  source: "all",
  agent: "",
  service: "",
  environment: "",
  tool: "",
  from: "",
  to: "",
  page: 1,
};
export function Logs() {
  const { db } = useHub(),
    [filters, set] = useState(initial);
  const { period, from, to, ...params } = filters;
  if (period === "custom") {
    if (from) params.from = +new Date(from);
    if (to) params.to = +new Date(to);
  } else if (period !== "all") {
    const dates = range(period);
    params.from = dates[0];
    params.to = dates.at(-1);
  }
  const [{ data, error }, retry] = useReport(
    "calls?" + new URLSearchParams(params),
  );
  function field(key, label) {
    return {
      "aria-label": label,
      value: filters[key],
      onChange: (e) => set({ ...filters, page: 1, [key]: e.target.value }),
    };
  }
  const pages = data && Math.max(1, Math.ceil(data.total / data.size));
  return (
    <>
      <Heading
        title="调用日志"
        sub={
          "日志保留 " + db.callLogDays + " 天，每 15 秒刷新。点击记录查看详情。"
        }
      >
        <button className="btn" onClick={retry}>
          <RotateCw size={15} />
          刷新
        </button>
        <button
          className="btn"
          disabled={!data?.rows.length}
          onClick={() => download(data.rows)}
        >
          <Download size={15} />
          导出本页 CSV
        </button>
      </Heading>
      <div className="panel logFilters">
        <input
          type="search"
          placeholder="搜索关键词、调用或审批 ID"
          maxLength={128}
          {...field("q", "搜索调用")}
        />
        <select {...field("period", "时间范围")}>
          <option value="all">全部时间</option>
          {Object.entries(periods).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
          <option value="custom">自定义时间</option>
        </select>
        <select {...field("status", "调用状态")}>
          <option value="all">全部状态</option>
          <option value="ok">成功</option>
          <option value="error">失败</option>
        </select>
        <select {...field("source", "调用来源")}>
          <option value="all">全部来源</option>
          <option value="agent">外部 Agent</option>
          <option value="console">控制台</option>
        </select>
        {period === "custom" && (
          <div className="dateInputs">
            <label>
              开始时间
              <input type="datetime-local" {...field("from", "开始时间")} />
            </label>
            <label>
              结束时间（不含）
              <input type="datetime-local" {...field("to", "结束时间")} />
            </label>
          </div>
        )}
        {Object.entries({
          agent: "Agent",
          service: "服务",
          environment: "环境",
          tool: "工具",
        }).map(([k, v]) => (
          <input
            key={k}
            type="search"
            placeholder={v + " 名称"}
            maxLength={128}
            {...field(k, v + " 名称")}
          />
        ))}
        <button className="link" onClick={() => set(initial)}>
          重置
        </button>
      </div>
      {data ? (
        <>
          <LogTable rows={data.rows} detailed />
          <div className="pager">
            <span>共 {count(data.total)} 条</span>
            <button
              className="btn slim"
              disabled={data.page <= 1}
              onClick={() => set({ ...filters, page: data.page - 1 })}
            >
              <ChevronLeft />
              上一页
            </button>
            {data.page} / {pages}
            <button
              className="btn slim"
              disabled={data.page >= pages}
              onClick={() => set({ ...filters, page: data.page + 1 })}
            >
              下一页
              <ChevronRight />
            </button>
          </div>
        </>
      ) : (
        <Loading error={error} retry={retry} />
      )}
    </>
  );
}
