/** 本地单机 ID：时间前缀保证大致有序，随机后缀避免碰撞 */
export function uid(prefix = ""): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return prefix ? `${prefix}_${t}${r}` : `${t}${r}`;
}

const ID_EPOCH_MIN = Date.UTC(2020, 0, 1);

/**
 * 从 uid 生成的 ID 里还原创建日（本地日期）。老数据没存创建时间时用它兜底。
 * 不是 uid 格式（演示数据、网页版导入的 ID）或时间不合理时返回 undefined。
 */
export function createdDateOfId(id: string, now: number = Date.now()): string | undefined {
  const body = id.includes("_") ? id.slice(id.lastIndexOf("_") + 1) : id;
  if (!/^[0-9a-z]{9,14}$/.test(body)) return undefined;
  const ms = parseInt(body.slice(0, 8), 36);
  if (!Number.isFinite(ms) || ms < ID_EPOCH_MIN || ms > now + 86_400_000) return undefined;
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
