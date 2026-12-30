// Wire types: what the servers (server.mjs and the Rust port, byte-for-byte the same) send to
// the page, and the lab model the shared reducer (state.mts) builds from it on both sides.
//   GET /stream (SSE)   event: snapshot → Hello · event: ev → LabEvent[] · event: sys → SysSample
//                       event: assets → AssetVersions (dev mode only)
//   GET /api/state      → Hello
//   GET /api/agent/:sid/:aid/thoughts → ThoughtsPage (loopback only)
// Declarations only: nothing here exists at run time (import type { … } from './types.mjs').

// ------------------------------------------------------------------ events (sanitizeEvent)

export type EventType =
  | 'session' | 'prompt' | 'tool_start' | 'tool_end' | 'wait' | 'agent_start' | 'agent_stop'
  | 'stop' | 'compact' | 'session_end' | 'usage' | 'think' | 'statusline' | 'repo' | 'country' | 'xmsg'
  | 'session_gone' | 'workflow' | 'background';
export type TalkKind = 'task' | 'report' | 'chat';
export type LinkKind = 'send' | 'handback' | 'xsession';
export type PromptSource = 'telegram' | 'terminal' | 'channel' | 'task' | 'watch';
export type RepoKind = 'repo' | 'submodule' | 'worktree';

/** Tokens per second of the latest finished reply (lib/tokrate.mjs); at = when that reply ended, ms. */
export interface TokenRate { tps: number; at: number }

/** Statusline fields a session reported (statuslineFields: absent keys are left out). */
export interface StatusLine {
  folder?: string;
  model?: string;
  effort?: string;
  fast?: true;
  agent?: string;
  vim?: string;
  ctxPct?: number;
  ctxUsed?: number;
  ctxSize?: number;
  five?: RateLimit;
  seven?: RateLimit;
  /** weekly limit of the Fable models (agent_lab.fable_week, from `claude -p /usage`) */
  fable?: RateLimit;
  cost?: number;
  durationMs?: number;
  added?: number;
  removed?: number;
  /** ultracode is on for the session (agent_lab.ultracode, from the transcript) */
  ultra?: true;
  /** permission mode of the session (agent_lab.permission_mode: default / auto / plan / acceptEdits …) */
  perm?: string;
  /** token rate of the session's latest reply (agent_lab.token_rate) */
  rate?: TokenRate;
  /** dynamic workflow size guideline (agent_lab.workflow_size, from ~/.claude.json) */
  wfSize?: string;
}
export interface RateLimit { pct: number; resets?: number }

export type RunState = 'running' | 'done' | 'failed' | 'stopped';

/** How a background job goes on (lib/bgtasks.mjs). The numbers are what the program itself printed last. */
export interface JobNews {
  /** its task id */
  id: string;
  /** `n` of `of` */
  n?: number;
  of?: number;
  /** or a percentage */
  pct?: number;
  /** when it last wrote something, ms */
  said?: number;
  /** what it wrote last, when it tells no numbers: one line, masked and cut. Other devices do not get it (server) */
  last?: string;
}

/** One event after sanitizeEvent (hook / transcript / demo → reducer → SSE `ev`). */
export interface LabEvent {
  ts: number;
  sid: string;
  aid: string;
  type: EventType;
  tool?: string;
  station?: string;
  summary?: string;
  label?: string;
  spawnLabel?: string;
  spawnType?: string;
  parentToolUseId?: string;
  talkTo?: string;
  talkKind?: TalkKind;
  agentType?: string;
  phase?: string;
  batch?: string;
  runState?: RunState;
  cwd?: string;
  ok?: boolean;
  /** Replay, idle notification or inferred timeout. */
  silent?: true;
  source?: PromptSource;
  model?: string;
  branch?: string;
  /** permission mode (hook permission_mode / transcript permissionMode): default, acceptEdits, plan, auto, bypassPermissions, … */
  perm?: string;
  /** 'usage': token rate of this agent's latest finished reply */
  rate?: TokenRate;
  lines?: { add: number; del: number };
  sl?: StatusLine;
  toolUseId?: string;
  tokens?: { ctx?: number; out?: number; outDelta?: number };
  /** agent kind (codex, copilot, …, see agents.mts); absent = Claude Code */
  agent?: string;
  /** type 'repo' */
  repo?: { key: string; name: string; branch: string; kind: RepoKind };
  home?: true;
  /** type 'country': key = hashed project folder, name = display name */
  key?: string;
  name?: string;
  by?: string;
  /** type 'xmsg' */
  k?: string;
  toSid?: string;
  toAid?: string;
  kind?: LinkKind;
  /** type 'background' */
  bg?: JobNews;
}

// ------------------------------------------------------------------ the lab model (state.mts)

export type AgentStatus = 'idle' | 'working' | 'waiting' | 'done';

export interface Agent {
  id: string;
  sid: string;
  kind: 'head' | 'researcher';
  label: string;
  agentType: string;
  phase: string;
  batch: string;
  status: AgentStatus;
  station: string;
  summary: string;
  tool: string;
  since: number;
  startedAt: number;
  endedAt: number | null;
  lastAt: number;
  toolAt?: number;
  /** sub-agents: the permission mode its own hooks report */
  perm?: string;
  rate?: TokenRate;
  /** head: only the end of a watch (Monitor) began this turn; 'again' once the watch is set again */
  watch?: 'over' | 'again';
  tools: Record<string, number>;
  toolTotal: number;
  tokens: { ctx: number; out: number };
  result: { station: string; ok: boolean; at: number } | null;
  repo: string;
  waiting: boolean;
  parentToolUseId?: string;
  parentId?: string;
  outcome?: 'failed' | 'stopped';
}

export interface Repo {
  name: string;
  branch: string;
  kind: RepoKind;
  /** last touched */
  at: number;
  /** first seen (orders the map's districts) */
  first: number;
}
/** sessionRepos() row. */
export interface RepoRow extends Repo { key: string; home: boolean }

export interface Talk { from: string; to: string; kind: TalkKind; at: number }

/** A command that runs beside the turns of a session: its description (or the first words), never the command. */
export interface BackgroundJob extends JobNews {
  /** who started it */
  aid: string;
  /** watch = a Monitor: it reports what it sees until its time is up */
  kind: 'shell' | 'watch';
  label: string;
  station: string;
  /** started */
  at: number;
  endedAt: number | null;
  state: RunState;
}

export interface Session {
  id: string;
  label: string;
  startedAt: number;
  lastAt: number;
  ended: boolean;
  hasActivity: boolean;
  agents: Record<string, Agent>;
  workflow?: Pick<LabEvent, 'ts' | 'batch' | 'label' | 'phase' | 'runState'>[];
  retired?: Pick<Agent, 'id' | 'batch' | 'phase' | 'label' | 'startedAt' | 'endedAt' | 'outcome' | 'parentId'>[];
  /** absent until the session has had one */
  background?: BackgroundJob[];
  pendingLabels: string[];
  spawns: Record<string, { label: string; type: string; parent?: string }>;
  talk: Talk | null;
  mail: { at: number; source: PromptSource } | null;
  /** perm: the permission mode from hook payloads / transcript records (absent until seen) */
  status: { model: string; branch: string; add: number; del: number; perm?: string };
  sl: (StatusLine & { at: number }) | null;
  repos: Record<string, Repo>;
  homeRepo: string;
  /** agent kind; absent = Claude Code */
  agent?: string;
  /** `by`: the session whose agent opened this one */
  country?: { name: string; key: string; by?: string };
}

export interface FeedEntry {
  n: number;
  ts: number;
  sid: string;
  aid: string;
  label: string;
  type: EventType;
  station: string;
  summary: string;
  tool: string;
  ok?: boolean;
}

export interface LinkEnd { sid: string; aid: string }
export interface Link { k: string; from: LinkEnd; to: LinkEnd; kind: LinkKind; at: number }

export interface LabState {
  sessions: Record<string, Session>;
  feed: FeedEntry[];
  seq: number;
  links: Link[];
  /** feed entry the last applyEvent() added (reducer side channel, not sent) */
  lastFeed?: FeedEntry | null;
}

/** snapshot(): the JSON-safe part of LabState. */
export type Snapshot = Pick<LabState, 'sessions' | 'feed' | 'seq' | 'links'>;

/** Dev mode: sha1 of the browser files (css → hot swap, js → reload). */
export interface AssetVersions { css: string; js: string }

/** SSE `snapshot` and GET /api/state. */
export interface Hello {
  state: Snapshot;
  serverNow: number;
  modes: string[];
  /** random per server start: the page spots a restart */
  boot: string;
  dev: boolean;
  assets: AssetVersions | null;
}

// ------------------------------------------------------------------ btop (SSE `sys`)

export interface SysProc {
  pid: number;
  name: string;
  cpu: number;
  role: '' | 'claude' | 'agent' | string;
  test: boolean;
  link: LinkEnd | null;
}
/** A process using a GPU (nvtop): VRAM / GTT bytes, GPU % (3D + compute) and media % (encode / decode); null = unknown yet. */
export interface GpuProc { pid: number; name: string; vram: number | null; gtt: number | null; gpu: number | null; media: number | null }
/**
 * One GPU (AMD from sysfs + fdinfo, NVIDIA from nvidia-smi): busy %, memory bytes, clocks MHz,
 * temperatures °C, power W, fan RPM / %, encode / decode % (encShared: one engine does both, AMD VCN).
 * null = the machine does not report it.
 */
export interface Gpu {
  name: string; busy: number | null; vramUsed: number | null; vramTotal: number | null;
  vendor: string | null; model: string | null;
  memBusy: number | null; gttUsed: number | null; gttTotal: number | null;
  sclk: number | null; sclkMax: number | null; mclk: number | null; mclkMax: number | null;
  enc: number | null; dec: number | null; encShared: boolean;
  temp: number | null; tempHot: number | null; tempMem: number | null;
  power: number | null; powerCap: number | null;
  fan: number | null; fanMax: number | null; fanPct: number | null;
  procs: GpuProc[];
}
/** One physical disk in a sample: rates since the last sample (bytes / s, operations / s). */
export interface SysDisk {
  name: string; kind: 'nvme' | 'sata' | 'mmc' | 'virtio';
  /** /sys/block/<name>/device/model (trimmed), null when the kernel gives none */
  model: string | null;
  /** "/" or the shortest mount point of the disk or its partitions, '' = not mounted */
  mount: string;
  /** capacity in bytes (null = unknown) */
  size: number | null;
  read: number; write: number; rops: number; wops: number;
}
/** Where the RAM goes (bytes; parseMemParts): the categories add up to the total. */
export interface MemParts { apps: number; shared: number; kernel: number; buffers: number; cache: number; free: number; huge: number; hugeFree: number }
/** One swap device (/proc/swaps; bytes): zram by name ("zram0"), partitions / files by path. */
export interface SwapRow { name: string; kind: 'zram' | 'partition' | 'file'; size: number; used: number; prio: number }
/** zram's own numbers (/sys/block/zram<N>/mm_stat, comp_algorithm): data stored, its compressed size, RAM taken. */
export interface ZramStat { orig: number; compr: number; mem: number; algo: string | null }
/** A sampled swap device: SwapRow + zram's numbers (null when not zram / unreadable). */
export type SysSwap = SwapRow & { zram: ZramStat | null };
/** One of the processes holding the most RAM: resident set in bytes. */
export interface MemTop { pid: number; name: string; rss: number }
/** One memory slot (Linux: udev's database, Windows: WMI): size null = empty slot; speeds MT/s. */
export interface Dimm {
  locator: string; bank: string | null; size: number | null; type: string | null;
  speed: number | null; conf: number | null; maker: string | null; part: string | null; rank: number | null; volt: number | null;
}
/** One network interface in a sample: bytes / s, link speed Mb/s (null = unknown, e.g. Wi-Fi), Wi-Fi signal dBm. */
export interface SysIface { name: string; kind: 'eth' | 'wifi' | 'virtual'; up: boolean; speed: number | null; signal: number | null; rx: number; tx: number }
export interface SysMem {
  total: number; used: number; avail: number; swapTotal: number; swapUsed: number;
  /** Linux only (older servers send neither) */
  parts?: MemParts | null;
  swaps?: SysSwap[];
}
export interface SysSample {
  t: number;
  platform: string;
  cpu: { total: number; cores: number[] };
  cores: number;
  load: number[] | null;
  mem: SysMem;
  /** ifaces: each real interface (Linux; older servers: absent) */
  net: { rx: number; tx: number; ifaces?: SysIface[] } | null;
  /** read / write = all disks together (bytes / s); disks = each physical disk (sampler order: by name) */
  disk: { read: number; write: number; disks?: SysDisk[] } | null;
  gpu: Gpu[];
  uptime: number | null;
  procs: SysProc[];
  nproc: number | null;
  /** CPU model (/proc/cpuinfo), package temperature °C (hwmon k10temp / coretemp…) and each core's clock MHz (cpufreq); Linux only */
  cpuHw?: { model: string | null; temp: number | null; freq: number[] };
  /** the processes holding the most RAM (Linux only) */
  memTop?: MemTop[];
  /** the memory slots (Linux with systemd, Windows; null = not available) */
  dimms?: Dimm[] | null;
}

// ------------------------------------------------------------------ thought log (local only)

/** `at` is null when the transcript record had no parseable timestamp. */
export type ThoughtEntry =
  | { at: number | null; kind: 'thinking'; text: string; redacted?: undefined }
  | { at: number | null; kind: 'thinking'; redacted: true; text?: undefined }
  | { at: number | null; kind: 'text'; text: string }
  | { at: number | null; kind: 'tool'; tool: string; summary: string; input?: string; line?: number; id?: string }
  | { at: number | null; kind: 'result'; ok: boolean; text?: string; tool?: string }
  | { at: number | null; kind: 'xmsg'; dir: 'in' | 'out'; peer: string; handback?: true }
  | { at: number | null; kind: 'peer'; from: string; handback: boolean; text?: string }
  | { at: number | null; kind: 'user'; source: PromptSource; text: string };
export type ThoughtKind = ThoughtEntry['kind'];

/** One tool call in full (GET /api/agent/:sid/:aid/call?line=&id=). ok is null while it runs. */
export interface CallDetail { tool: string; at: number | null; endedAt: number | null; ok: boolean | null; fields: { name: string; text: string }[]; output: string }

/** 200 body of the thoughts route (errors: { local: false } | { error }). */
export interface ThoughtsPage {
  entries: ThoughtEntry[];
  next: number | null;
  end: number;
  redactedThinking: number;
}
