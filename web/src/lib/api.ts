// Typed client for the SmartDNS panel API.

const TOKEN_KEY = "smartdns.token";

export const auth = {
  get token() {
    return localStorage.getItem(TOKEN_KEY);
  },
  set(token: string) {
    localStorage.setItem(TOKEN_KEY, token);
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
  },
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = auth.token;
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && !path.startsWith("/api/admin/token") && !path.startsWith("/api/portal")) {
    auth.clear();
    window.dispatchEvent(new Event("smartdns:logout"));
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // axum rejections (bad JSON, missing fields) come back as plain text
  }
  if (!res.ok) {
    const plain = !data && text ? text.split(":").slice(-1)[0].trim() : "";
    const msg: string = data?.detail ?? (plain || `Request failed (${res.status})`);
    throw new ApiError(res.status, msg.charAt(0).toUpperCase() + msg.slice(1));
  }
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>("GET", p),
  post: <T>(p: string, b?: unknown) => request<T>("POST", p, b ?? {}),
  put: <T>(p: string, b: unknown) => request<T>("PUT", p, b),
  del: <T>(p: string) => request<T>("DELETE", p),
};

// ---------- types ----------

export type UserStatus = "active" | "disabled" | "limited" | "expired" | "on_hold";
export type ResetStrategy = "no_reset" | "day" | "week" | "month" | "year";
export type Action = "proxy" | "block" | "direct";
export type RuleAction = Action | { rewrite: string };

export interface RoleLimits {
  data_limit_min: number | null;
  data_limit_max: number | null;
  expire_days_min: number | null;
  expire_days_max: number | null;
  device_limit_max: number | null;
  allowed_profile_ids: number[] | null;
  allowed_template_ids: number[] | null;
  allowed_node_ids: number[] | null;
  require_template: boolean;
  allow_reset_strategy: boolean | null;
  allow_next_plan: boolean | null;
  allow_on_hold: boolean | null;
}

export interface Admin {
  id: number;
  username: string;
  is_sudo: boolean;
  disabled: boolean;
  max_users: number | null;
  max_data_bytes: number | null;
  role_id: number | null;
  role_name: string | null;
  note: string;
  totp_enabled: boolean;
  last_login_at: string | null;
  users_count: number;
  active_users: number;
  used_bytes: number;
  created_at: string;
}

/** The signed-in admin, with resolved permissions. */
export interface Me extends Admin {
  permissions: Record<string, boolean>;
  limits: RoleLimits;
}

export interface Role {
  id: number;
  name: string;
  description: string;
  permissions: Record<string, boolean>;
  limits: RoleLimits;
  created_at: string;
  admins: number;
}

export interface PermissionInfo {
  key: string;
  label: string;
  default: boolean;
}

export interface ApiKey {
  id: number;
  admin_id: number;
  admin_username: string;
  name: string;
  prefix: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked: boolean;
  created_at: string;
}

export interface Template {
  id: number;
  name: string;
  data_limit: number | null;
  duration_days: number | null;
  start_on_first_use: boolean;
  reset_strategy: ResetStrategy;
  device_limit: number | null;
  profile_id: number | null;
  node_ids: number[] | null;
  username_prefix: string;
  username_suffix: string;
  disabled: boolean;
  created_at: string;
  users_created?: number;
}

export interface NextPlan {
  template_id: number | null;
  data_limit: number | null;
  duration_days: number | null;
  add_remaining: boolean;
}

export interface Device {
  id: number;
  name: string;
  token: string;
  created_at?: string;
}

export interface User {
  id: number;
  username: string;
  admin_id: number | null;
  profile_id: number | null;
  /** Servers this user may use; null means every server. */
  node_ids: number[] | null;
  template_id: number | null;
  status: UserStatus;
  data_limit: number | null;
  used_bytes: number;
  lifetime_used_bytes: number;
  expire_at: string | null;
  on_hold_duration_secs: number | null;
  on_hold_timeout: string | null;
  reset_strategy: ResetStrategy;
  last_reset_at: string;
  device_limit: number | null;
  next_plan: NextPlan | null;
  auto_delete_days: number | null;
  sub_token: string;
  dns_token: string;
  note: string;
  online_at: string | null;
  status_changed_at: string;
  created_at: string;
  admin_username: string | null;
  ips: string[];
  devices: Device[];
  subscription_url: string;
}

export interface NodeStats {
  qps?: number;
  cache_hit_rate?: number;
  dns_queries?: number;
  dns_refused?: number;
  cache_hits?: number;
  relay_active?: number;
  relay_total?: number;
  uptime_secs?: number;
  users?: number;
  latency_ms?: number;
  system?: SystemInfo | null;
}

export interface SystemInfo {
  cpu_percent: number;
  cpus: number;
  load1: number;
  mem_total: number;
  mem_used: number;
  disk_total: number;
  disk_used: number;
  net_rx: number;
  net_tx: number;
  uptime_secs: number;
}

export interface Node {
  id: number;
  name: string;
  api_address: string;
  fingerprint: string;
  public_ipv4: string | null;
  public_ipv6: string | null;
  usage_coefficient: number;
  disabled: boolean;
  status: string;
  message: string | null;
  applied_version: number;
  node_version: string | null;
  last_seen_at: string | null;
  created_at: string;
  stats: NodeStats;
  data_limit: number | null;
  used_bytes: number;
  reset_strategy: ResetStrategy;
  last_reset_at: string;
  dns_domain: string | null;
  /** ISO 3166 two-letter code. */
  country: string | null;
}

/** What any admin may see of a node, for choosing a user's servers. */
export interface NodeBrief {
  id: number;
  name: string;
  country: string | null;
  disabled: boolean;
}

export interface LogLine {
  seq: number;
  at: number;
  level: string;
  message: string;
}

export interface SubscriptionSettings {
  title: string;
  support_url: string | null;
  announcement: string;
  allow_self_ip: boolean;
  hidden_guides: string[];
  extra_guides: { title: string; steps: string[] }[];
}

export interface CleanupSettings {
  delete_expired_after_days: number | null;
  include_limited: boolean;
  usage_retention_days: number | null;
  node_stats_retention_days: number;
}

export interface HealthSettings {
  fail_threshold: number;
  recover_threshold: number;
  slow_ms: number;
}

export interface Service {
  id: number;
  name: string;
  category: string;
  domains: string[];
}

export interface Rule {
  pattern: string;
  action: RuleAction;
}

export interface Profile {
  id: number;
  name: string;
  description: string;
  services: { service_id: number; action: Action }[];
  rules: Rule[];
}

export interface NodeSettings {
  upstreams: string[];
  block_mode: "zero_ip" | "nxdomain";
  public_mode: boolean;
  default_profile: number | null;
}

export interface SystemStats {
  total_users: number;
  users_by_status: Partial<Record<UserStatus, number>>;
  online_users: number;
  total_used_bytes: number;
  nodes_total?: number;
  nodes_connected?: number;
  config_version?: number;
}

export interface UsagePoint {
  day: string;
  up: number;
  down: number;
}

export interface Alert {
  level: "critical" | "warning" | "info";
  kind: string;
  title: string;
  detail?: string;
  user_id?: number;
  node_id?: number;
  used_bytes?: number;
  data_limit?: number | null;
  at: string | null;
}

export interface Portal {
  username: string;
  status: UserStatus;
  used_bytes: number;
  data_limit: number | null;
  expire_at: string | null;
  reset_strategy: ResetStrategy;
  device_limit: number | null;
  ips: string[];
  your_ip: string;
  your_ip_registered: boolean;
  servers: { id: number; name: string; country: string | null; ipv4: string | null; ipv6: string | null; dns_domain: string | null }[];
  devices: Device[];
  on_hold_duration_secs: number | null;
  next_plan: NextPlan | null;
  page: SubscriptionSettings;
}

export interface Statistics {
  days: number;
  series: { day: string; bytes: number; new_users: number; active_users: number }[];
  by_node: { node_id: number | null; name: string | null; up: number; down: number }[];
  top_users: { user_id: number; username: string; bytes: number }[];
  /** Sudo only. */
  by_admin?: { admin_id: number | null; username: string; users: number; active_users: number; bytes: number }[];
}

export interface Resources {
  panel: { version: string; uptime_secs: number; database_bytes: number; system: SystemInfo | null };
  nodes: { id: number; name: string; status: Node["status"]; system: SystemInfo | null }[];
}
