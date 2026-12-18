import React from "react";
import {
  siGithub,
  siPostgresql,
  siNotion,
  siBrave,
  siRedis,
  siLinear,
  siSentry,
  siModelcontextprotocol as mcp,
  siSupabase,
} from "simple-icons";
import {
  BookHeart,
  Cloud,
  Terminal,
  Database,
  CodeXml,
  FileText,
  ChartNoAxesCombined,
  Languages,
  ClipboardList,
  FileSearch,
  WandSparkles,
  Box,
} from "lucide-react";

export function Brand() {
  return (
    <div className="brand">
      <svg
        width="34"
        height="36"
        viewBox="0 0 36 36"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M2 12L17 3.4Q18 2.8 19 3.4L34 12V18L19 26.6Q18 27.2 17 26.6L12.5 24 28.9 14.6 18 8.4 2 17.6Z"
          fill="#225df6"
        />
        <path
          d="M34 24L19 32.6Q18 33.2 17 32.6L2 24V18L17 9.4Q18 8.8 19 9.4L23.5 12 7.1 21.4 18 27.6 34 18.4Z"
          fill="#388cff"
        />
        <path d="m2 18 5.1 3.4L18 27.6V33L2 24Z" fill="#1544de" />
      </svg>
      <span>
        Relay<span>Hub</span>
      </span>
    </div>
  );
}
export function SymbolMCP({ size = 19 }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor">
      <path d={mcp.path} />
    </svg>
  );
}
const marks = {
  github: [siGithub, "#171a21", "#f3f4f7"],
  postgres: [siPostgresql, "#32658f", "#ecf5fe"],
  notion: [siNotion, "#111", "#f6f6f6"],
  brave: [siBrave, "#ff511c", "#fff3ed"],
  redis: [siRedis, "#df312c", "#fff0f1"],
  linear: [siLinear, "#5659d8", "#eff0ff"],
  sentry: [siSentry, "#392d49", "#f6f1ff"],
  supabase: [siSupabase, "#24b883", "#e7faf3"],
};
const icons = {
  alidns: Cloud,
  xhs: BookHeart,
  ssh: Terminal,
  mysql: Database,
  code: CodeXml,
  write: FileText,
  chart: ChartNoAxesCombined,
  translate: Languages,
  meeting: ClipboardList,
  read: FileSearch,
  skill: WandSparkles,
  service: Box,
};
export function Mark({ item }) {
  let [m, c, b] = marks[item.key] || [],
    I = icons[item.key] || icons[item.kind];
  return (
    <div className={"mark " + item.key} style={{ color: c, background: b }}>
      {m ? (
        <svg viewBox="0 0 24 24" width="27" height="27" fill="currentColor">
          {item.key === "postgres" ? (
            <>
              <path d={m.path.split("zM")[0] + "z"} />
              <path fill="white" d={m.path} />
            </>
          ) : (
            <path d={m.path} />
          )}
        </svg>
      ) : item.key === "figma" ? (
        <svg width="19" height="28" viewBox="0 0 20 30">
          <path fill="#F24E1E" d="M10 0H5a5 5 0 0 0 0 10h5z" />
          <path fill="#FF7262" d="M10 0h5a5 5 0 0 1 0 10h-5z" />
          <path fill="#A259FF" d="M10 10H5a5 5 0 0 0 0 10h5z" />
          <circle cx="15" cy="15" r="5" fill="#1ABCFE" />
          <path fill="#0ACF83" d="M10 20H5a5 5 0 1 0 5 5z" />
        </svg>
      ) : item.key === "drive" ? (
        <svg width="28" height="26" viewBox="0 0 32 28">
          <path fill="#0066da" d="M0 19l5 9 6-9z" />
          <path fill="#00ac47" d="M0 19 11 0l5 9-5 10z" />
          <path fill="#00832d" d="M11 0h10l-5 9z" />
          <path fill="#ffba00" d="m21 0 11 19H21L16 9z" />
          <path fill="#2684fc" d="M11 19h10l6 9H5z" />
          <path fill="#ea4335" d="M21 19h11l-5 9z" />
        </svg>
      ) : item.key === "cloud" ? (
        <svg viewBox="0 0 48 32" width="32">
          <path
            fill="#f6821f"
            d="M1 24a7 7 0 0 1 7-7A6 6 0 0 1 15 10 12 12 0 0 1 38 14L32 24H1Z"
          />
          <path fill="#faae40" d="M33 24l5-10q9 0 10 10Z" />
          <path
            stroke="white"
            strokeWidth="1.8"
            fill="none"
            d="M19 19h12q2 0 4-3l3-4"
          />
        </svg>
      ) : (
        <I size={23} />
      )}
    </div>
  );
}

// Isometric gateway illustration. Each bus terminates in a small status light.
export function GatewayArt() {
  const slab =
    "M-74 -5 -10 -38 Q0 -43 10 -38L74 -5 Q84 0 74 5L10 38Q0 43 -10 38L-74 5Q-84 0 -74 -5Z";
  const wall =
    "M-79 0V12 Q-79 15 -74 17L-10 50Q0 55 10 50L74 17Q79 15 79 12V0Z";
  const traces = [
    "M-52 -12 -120 -47H-175L-250 -86",
    "M-62 -3 -127 -3 -182 -31 -238 -31 -304 -65",
    "M-60 8 -110 34H-177L-246 70H-332",
    "M-34 25 -92 55 -92 67 -145 94",
    "M-75 13 -164 13 -211 -11 -315 -11",
    "M-53 -23 -86 -40 -86 -51 -162 -91",
  ];
  return (
    <svg
      className="art"
      viewBox="0 0 565 160"
      fill="none"
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="fade">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".55" stopColor="white" />
        </linearGradient>
        <mask id="mask">
          <rect width="565" height="160" fill="url(#fade)" />
        </mask>
        <pattern id="grid" width="54" height="28" patternUnits="userSpaceOnUse">
          <path
            d="M0 0 54 28M0 28 54 0"
            stroke="#b6d3ff"
            strokeOpacity=".36"
            strokeWidth=".65"
          />
          <circle cx="27" cy="14" r="1" fill="#94bbff" opacity=".7" />
        </pattern>
        <linearGradient id="top" x1="0" y1="0" x2=".8" y2=".85">
          <stop stopColor="#98e0ff" />
          <stop offset=".45" stopColor="#4a9aff" />
          <stop offset="1" stopColor="#1d57fa" />
        </linearGradient>
        <linearGradient id="side">
          <stop stopColor="#3166ef" />
          <stop offset=".44" stopColor="#1842db" />
          <stop offset=".49" stopColor="#2669fe" />
          <stop offset=".54" stopColor="#599fff" />
          <stop offset="1" stopColor="#2464fc" />
        </linearGradient>
        <linearGradient id="ice">
          <stop stopColor="#bcd7ff" />
          <stop offset=".45" stopColor="#689cff" />
          <stop offset=".52" stopColor="#a3ceff" />
          <stop offset="1" stopColor="#d5efff" />
        </linearGradient>
        <linearGradient id="glass" x2=".9" y2="1">
          <stop stopColor="white" />
          <stop offset=".56" stopColor="#bbd9ff" />
          <stop offset="1" stopColor="#f1faff" />
        </linearGradient>
        <filter id="glow" x="-50%" y="-100%" width="200%" height="300%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
      </defs>
      <g mask="url(#mask)">
        <rect width="565" height="160" fill="url(#grid)" />
        <g transform="translate(375 76)">
          {[1, -1].map((sign) => (
            <g key={sign} transform={"scale(" + sign + " 1)"}>
              {traces.map((d, i) => (
                <path
                  key={d}
                  d={d}
                  stroke={
                    [
                      "#7db2ff",
                      "#91baff",
                      "#569bff",
                      "#5590ff",
                      "#b3d4ff",
                      "#92c2ff",
                    ][i]
                  }
                  strokeWidth={i === 2 ? 1.5 : 1.1}
                  strokeLinejoin="round"
                />
              ))}
              {[
                [-120, -47],
                [-182, -31],
                [-240, -11],
                [-149, 34],
                [-92, 55],
                [-86, -51],
                [-109, -3],
                [-210, 51],
              ].map(([x, y], i) => (
                <g key={i} transform={"translate(" + x + " " + y + ")"}>
                  <ellipse rx="6.5" ry="4.2" fill="#88b9ff" opacity=".3" />
                  <ellipse
                    rx="4.1"
                    ry="2.8"
                    fill="#478bff"
                    stroke="white"
                    strokeWidth="1.5"
                  />
                </g>
              ))}
            </g>
          ))}
          <g transform="scale(.855)">
            <path
              d={slab}
              transform="translate(0 35) scale(1.05)"
              fill="#4183ff"
              opacity=".5"
              filter="url(#glow)"
            />
            {[21, 0, -22].map((y, i) => (
              <g key={y} transform={"translate(0 " + y + ")"}>
                <path
                  d={wall}
                  fill={i === 2 ? "url(#side)" : "url(#ice)"}
                  stroke="#7db7ff"
                  strokeWidth=".8"
                />
                <path
                  d={slab}
                  fill={i === 2 ? "url(#top)" : "url(#glass)"}
                  stroke={i === 2 ? "#97ccff" : "white"}
                  strokeWidth="1.5"
                />
                <path
                  d={slab}
                  transform="scale(.93)"
                  stroke="#fff"
                  opacity=".42"
                  strokeWidth=".9"
                />
                {i < 2 && (
                  <path
                    d={slab}
                    transform="translate(0 -5) scale(.87)"
                    fill="#2365ef"
                    opacity=".66"
                    filter="url(#glow)"
                  />
                )}
                {[-65, -59, -53].map((x) => (
                  <circle
                    key={x}
                    cx={x}
                    cy={12 + (x + 65) * 0.52}
                    r="1.4"
                    fill="white"
                  />
                ))}
                <path
                  d="m40 26 26-13.4"
                  stroke="#fff"
                  opacity=".72"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                />
              </g>
            ))}
            <path
              d={mcp.path}
              fill="#fff"
              transform="translate(0 -22) scale(2.48 1.54) rotate(-2) translate(-12 -12)"
            />
          </g>
        </g>
      </g>
    </svg>
  );
}
