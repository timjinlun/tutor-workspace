/**
 * 状态与 Command。
 * 每个改数据的操作都是一个具名 action；涉及课的操作把审计条目交给 Repository。
 * UI 不能直接 set 状态，只能调 action。
 */
import { create } from "zustand";
import { incomeInMonth } from "@/core/finance";
import type { FeedbackPoint } from "@/core/lesson-feedback";
import { incomeChanges, jarSettings } from "@/core/jar";
import { coinEmissionShape } from "@/core/coin-queue";
import type { AuditEntry, Class, CoinPilePose, Course, Expense, ID, ISODate, Lead, LessonTemplate, Material, OtherIncome, Payment, Settings, State, Student, Teacher, Todo } from "@/core/types";
import { emptyState, normalizeState } from "@/core/types";
import { uid } from "@/core/id";
import { todayISO } from "@/core/date";
import { demoState } from "@/core/demo";
import { previewImport, type ImportPreview } from "@/core/data-import";
import { cancelLesson, completeLesson, copyFromLastWeek, logLesson, rescheduleLesson, scheduleLesson, undoLesson, type DayItem, type LogLessonInput } from "@/core/lesson";
import { cancelGroup, completeClass, logClass, scheduleClass, type Attendance, type ClassLessonInput } from "@/core/klass";
import { createEntitlements, type Entitlements, type Tier } from "@/entitlements";
import type { Repository } from "@/data/repository";
import { platform } from "@/platform";
import { createStudentProfileActions, type StudentProfileActions } from "./student-profile";
import { createLearningRecordActions, type LearningRecordActions } from "./learning-records";

export type Page = "today" | "students" | "schedule" | "courses" | "finance" | "more" | "settings" | "leads" | "materials" | "referral";
export interface Route {
  page: Page;
  studentId?: ID;
  /** 导航意图：打开该学员某节课的学习记录编辑器。 */
  recordLessonId?: ID;
}

export interface JarFeedback { origin?: FeedbackPoint; monthDelta?: number; seq: number; changes: { id: string; amount: number }[] }
export interface Store extends StudentProfileActions, LearningRecordActions {
  jarFeedback: JarFeedback;
  refreshJarSettings(): void;
  s: State;
  ready: boolean;
  saveError: string | null;
  route: Route;
  ent: Entitlements;
  /** 自定义壁纸 data URL，存在平台层，不进 State */
  wallpaper: string | null;
  setWallpaper(url: string | null): void;
  /* 生命周期 */
  hydrate(repo: Repository): Promise<void>;
  /* 导航 */
  go(route: Route): void;
  /* 课 */
  complete(item: DayItem, origin?: FeedbackPoint): void;
  undo(lessonId: ID): void;
  cancel(item: DayItem): void;
  log(input: LogLessonInput): void;
  schedule(input: LogLessonInput): void;
  reschedule(item: DayItem, to: { date: ISODate; time: string }): void;
  /* 班课 */
  scheduleClass(input: ClassLessonInput): void;
  logClass(input: ClassLessonInput): void;
  completeClass(items: DayItem[], attendance: Attendance, origin?: FeedbackPoint): void;
  cancelGroup(items: DayItem[]): void;
  addClass(input: Omit<Class, "id" | "active">): { ok: true; cls: Class } | { ok: false; reason: string };
  updateClass(id: ID, patch: Partial<Class>): { ok: true } | { ok: false; reason: string };
  removeClass(id: ID): void;
  copyLastWeek(date: ISODate): number;
  /* 学员 / 缴费 */
  addStudent(input: Pick<Student, "name" | "courseIds" | "note">): Student;
  updateStudent(id: ID, patch: Partial<Student>): void;
  removeStudent(id: ID): void;
  /** 按给定 id 顺序重排（只影响传入的那些） */
  reorderStudents(ids: ID[]): void;
  addPayment(input: Omit<Payment, "id">): void;
  removePayment(id: ID): void;
  /* 课表 / 课程 / 老师 */
  /** startDate 不传 = 从今天起生效 */
  addTemplate(input: Omit<LessonTemplate, "id" | "active">): void;
  updateTemplate(id: ID, patch: Partial<LessonTemplate>): void;
  removeTemplate(id: ID): void;
  addCourse(input: Omit<Course, "id">): Course;
  updateCourse(id: ID, patch: Partial<Course>): void;
  removeCourse(id: ID): { ok: true } | { ok: false; reason: string };
  addTeacher(input: Omit<Teacher, "id">): { ok: true } | { ok: false; reason: string };
  updateTeacher(id: ID, patch: Partial<Teacher>): void;
  removeTeacher(id: ID): { ok: true } | { ok: false; reason: string };
  /* 收支 */
  addExpense(input: Omit<Expense, "id">): void;
  removeExpense(id: ID): void;
  addOtherIncome(input: Omit<OtherIncome, "id">): void;
  removeOtherIncome(id: ID): void;
  /* 潜在学员 / 资料 */
  addLead(input: Omit<Lead, "id" | "createdAt" | "lastFollow">): { ok: true } | { ok: false; reason: string };
  updateLead(id: ID, patch: Partial<Lead>): void;
  removeLead(id: ID): void;
  addMaterial(input: Omit<Material, "id" | "createdAt">): void;
  updateMaterial(id: ID, patch: Partial<Material>): void;
  removeMaterial(id: ID): void;
  /* 待办 */
  toggleTodo(id: ID): void;
  addTodo(input: Omit<Todo, "id" | "done">): void;
  /* 设置 / 数据 */
  updateSettings(patch: Partial<Settings>): void;
  saveCoinPile(coins: CoinPilePose[], settledLessonIds?: ID[]): void;
  replaceState(next: State, reason: AuditEntry["kind"]): void;
  /** 选完文件后的待确认导入；确认前不动现有数据 */
  pendingImport: ImportPreview | null;
  requestImport(raw: unknown): boolean;
  confirmImport(): void;
  cancelImport(): void;
  loadDemo(): void;
  clearAll(): void;
  setTier(t: Tier): void;
}

let repo: Repository | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function persist(get: () => Store, set: (p: Partial<Store>) => void) {
  if (!repo) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await repo!.save(get().s);
      if (get().saveError) set({ saveError: null });
    } catch (e) {
      platform.logging.error("State persistence failed", e);
      set({ saveError: e instanceof Error ? e.message : String(e) });
    }
  }, 150);
}

/** 页面卸载前调用：防抖里还压着一次保存就立刻同步写掉 */
export function flushPendingSave() {
  if (!repo || !saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  repo.saveSync(useStore.getState().s);
}

function recordAudit(entry: AuditEntry) {
  void repo?.audit(entry);
}

export const useStore = create<Store>((set, get) => {
  /** 所有变更走这里：更新状态 + 触发持久化 */
  const commit = (patch: Partial<State>, origin?: FeedbackPoint) => {
    const changes = patch.lessons ? incomeChanges(get().s.lessons, patch.lessons) : [];
    const next = { ...get().s, ...patch };
    next.settings = { ...next.settings, ...jarSettings(next, todayISO()) };
    if (changes.length) {
      const changedIds = new Set(changes.map((change) => change.id));
      const pendingCoinDrops = next.settings.pendingCoinDrops.filter((drop) => !changedIds.has(drop.lessonId));
      for (const change of changes) {
        if (change.amount <= 0) continue;
        const shape = coinEmissionShape(change.amount, next.settings.coinValue.amount);
        pendingCoinDrops.push({
          lessonId: change.id,
          amount: change.amount,
          coinValue: next.settings.coinValue.amount,
          ...shape,
        });
      }
      next.settings = { ...next.settings, pendingCoinDrops };
    }
    set({ s: next, ...(changes.length ? { jarFeedback: { seq: get().jarFeedback.seq + 1, changes, origin, monthDelta: incomeInMonth(next, todayISO().slice(0, 7)) - incomeInMonth(get().s, todayISO().slice(0, 7)) } } : {}) });
    persist(get, set);
  };
  const audited = (entry: AuditEntry) => {
    recordAudit(entry);
    return entry;
  };

  return {
    ...createStudentProfileActions(() => get().s, commit),
    ...createLearningRecordActions(() => get().s, commit),
    s: emptyState(),
    jarFeedback: { seq: 0, changes: [] },
    refreshJarSettings() {
      const s = get().s;
      const patch = jarSettings(s, todayISO());
      if (patch.coinValue !== s.settings.coinValue || patch.jarCapacity !== s.settings.jarCapacity) commit({ settings: { ...s.settings, ...patch } });
    },
    ready: false,
    saveError: null,
    route: { page: "today" },
    ent: createEntitlements("free"),
    wallpaper: null,
    setWallpaper: (url) => set({ wallpaper: url }),
    pendingImport: null,

    async hydrate(r) {
      repo = r;
      const loaded = await r.load();
      const s = loaded ? normalizeState(loaded) : demoState();
      s.settings = { ...s.settings, ...jarSettings({ ...s, settings: { ...s.settings, jarCapacity: loaded?.settings.jarCapacity ?? 0 } }, todayISO()) };
      set({ s, ready: true, jarFeedback: { seq: 0, changes: [] } });
      persist(get, set);
      void platform.wallpaper.get().then((w) => w && set({ wallpaper: w }));
    },

    go: (route) => set({ route }),

    complete(item, origin) {
      const existing = get().s.lessons.find((l) => item.virtual ? l.templateId === item.templateId && l.date === item.date && l.studentId === item.studentId : l.id === item.id);
      if (existing && existing.status !== "scheduled") return;
      if (existing) item = { ...existing, virtual: false };
      if (item.status !== "scheduled") return;
      const { lessons, audit } = completeLesson(get().s, item);
      commit({ lessons }, origin);
      audited(audit);
    },
    undo(lessonId) {
      const r = undoLesson(get().s, lessonId);
      if (!r) return;
      commit({ lessons: r.lessons });
      audited(r.audit);
    },
    cancel(item) {
      const { lessons, audit } = cancelLesson(get().s, item);
      commit({ lessons });
      audited(audit);
    },
    log(input) {
      const { lessons, audit } = logLesson(get().s, input);
      commit({ lessons });
      audited(audit);
    },
    schedule(input) {
      const { lessons, audit } = scheduleLesson(get().s, input);
      commit({ lessons });
      audited(audit);
    },
    reschedule(item, to) {
      const r = rescheduleLesson(get().s, item, to);
      if (!r) return;
      commit({ lessons: r.lessons });
      audited(r.audit);
    },
    scheduleClass(input) {
      const r = scheduleClass(get().s, input);
      if (!r) return;
      commit({ lessons: r.lessons });
      audited(r.audit);
    },
    logClass(input) {
      const r = logClass(get().s, input);
      if (!r) return;
      commit({ lessons: r.lessons });
      audited(r.audit);
    },
    completeClass(items, attendance, origin) {
      items = items.map((item) => {
        const existing = get().s.lessons.find((l) => item.virtual ? l.templateId === item.templateId && l.date === item.date && l.studentId === item.studentId : l.id === item.id);
        return existing ? { ...existing, virtual: false } : item;
      });
      const r = completeClass(get().s, items, attendance);
      if (!r) return;
      commit({ lessons: r.lessons }, origin);
      audited(r.audit);
    },
    cancelGroup(items) {
      const r = cancelGroup(get().s, items);
      if (!r) return;
      commit({ lessons: r.lessons });
      audited(r.audit);
    },
    addClass(input) {
      const s = get().s;
      const c1 = get().ent.check("classes", s.classes.filter((c) => c.active).length);
      if (!c1.ok) return c1;
      const c2 = get().ent.check("classSize", input.studentIds.length - 1);
      if (!c2.ok) return c2;
      const cls: Class = { id: uid("k"), active: true, ...input };
      commit({ classes: [...s.classes, cls] });
      return { ok: true, cls };
    },
    updateClass(id, patch) {
      if (patch.studentIds) {
        const c = get().ent.check("classSize", patch.studentIds.length - 1);
        if (!c.ok) return c;
      }
      commit({ classes: get().s.classes.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
      return { ok: true };
    },
    removeClass(id) {
      const s = get().s;
      /* 已经打过卡的记录留着（那是真实发生的），只删班级和它的固定课 */
      commit({ classes: s.classes.filter((c) => c.id !== id), templates: s.templates.filter((t) => t.classId !== id) });
    },
    copyLastWeek(date) {
      const added = copyFromLastWeek(get().s, date);
      if (added.length) commit({ lessons: [...get().s.lessons, ...added] });
      return added.length;
    },

    addStudent(input) {
      const order = get().s.students.reduce((m, x) => Math.max(m, x.sortOrder), -1) + 1;
      const st: Student = { id: uid("s"), ...input, createdAt: todayISO(), archived: false, sortOrder: order };
      commit({ students: [...get().s.students, st] });
      return st;
    },
    updateStudent(id, patch) {
      commit({ students: get().s.students.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
    },
    removeStudent(id) {
      const s = get().s;
      const st = s.students.find((x) => x.id === id);
      commit({
        students: s.students.filter((x) => x.id !== id),
        learningRecords: s.learningRecords.filter((x) => x.studentId !== id),
        payments: s.payments.filter((x) => x.studentId !== id),
        lessons: s.lessons.filter((x) => x.studentId !== id),
        templates: s.templates.filter((x) => x.studentId !== id),
        classes: s.classes.map((c) => (c.studentIds.includes(id) ? { ...c, studentIds: c.studentIds.filter((x) => x !== id) } : c)),
      });
      audited({ id: uid("a"), at: new Date().toISOString(), kind: "student.remove", summary: `删除学员 ${st?.name ?? id}`, payload: { studentId: id } });
    },
    reorderStudents(ids) {
      const pos = new Map(ids.map((id, i) => [id, i]));
      const base = Math.min(...get().s.students.filter((x) => pos.has(x.id)).map((x) => x.sortOrder));
      commit({ students: get().s.students.map((x) => (pos.has(x.id) ? { ...x, sortOrder: base + pos.get(x.id)! } : x)) });
    },
    addPayment(input) {
      const p: Payment = { id: uid("p"), ...input };
      commit({ payments: [...get().s.payments, p] });
      const name = get().s.students.find((x) => x.id === p.studentId)?.name ?? "";
      audited({ id: uid("a"), at: new Date().toISOString(), kind: "payment.add", summary: `${name} 缴费 ¥${p.amount} · ${p.hours} 课时`, payload: { ...p } });
    },
    removePayment(id) {
      const p = get().s.payments.find((x) => x.id === id);
      commit({ payments: get().s.payments.filter((x) => x.id !== id) });
      if (p) audited({ id: uid("a"), at: new Date().toISOString(), kind: "payment.remove", summary: `删除缴费 ¥${p.amount}`, payload: { ...p } });
    },

    addTemplate(input) {
      const s = get().s;
      /* 给学员排了一门还没报的课（比如刚建的新课程）：顺手把这门课记到学员名下 */
      const enroll = !input.classId && s.courses.some((c) => c.id === input.courseId);
      commit({
        templates: [...s.templates, { id: uid("tp"), active: true, ...input, startDate: input.startDate || todayISO() }],
        ...(enroll ? { students: s.students.map((st) => (st.id === input.studentId && !st.courseIds.includes(input.courseId) ? { ...st, courseIds: [...st.courseIds, input.courseId] } : st)) } : {}),
      });
    },
    updateTemplate(id, patch) {
      commit({ templates: get().s.templates.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
    },
    removeTemplate(id) {
      commit({ templates: get().s.templates.filter((t) => t.id !== id) });
    },
    addCourse(input) {
      const c: Course = { id: uid("c"), ...input };
      commit({ courses: [...get().s.courses, c] });
      return c;
    },
    updateCourse(id, patch) {
      commit({ courses: get().s.courses.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
    },
    removeCourse(id) {
      const s = get().s;
      const users = s.students.filter((x) => x.courseIds.includes(id)).length;
      if (users > 0) return { ok: false, reason: `还有 ${users} 位学员在上这门课，先改学员的课程再删。` };
      const classes = s.classes.filter((c) => c.courseId === id).length;
      if (classes > 0) return { ok: false, reason: `还有 ${classes} 个班在上这门课，先改班级的课程再删。` };
      commit({ courses: s.courses.filter((c) => c.id !== id), templates: s.templates.filter((t) => t.courseId !== id) });
      return { ok: true };
    },
    addTeacher(input) {
      const check = get().ent.check("teachers", get().s.teachers.length);
      if (!check.ok) return { ok: false, reason: check.reason };
      commit({ teachers: [...get().s.teachers, { id: uid("t"), ...input }] });
      return { ok: true };
    },

    updateTeacher(id, patch) {
      commit({ teachers: get().s.teachers.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
    },
    removeTeacher(id) {
      const s = get().s;
      const t = s.teachers.find((x) => x.id === id);
      if (t?.self) return { ok: false, reason: "这是你自己，删不掉。改称呼请去设置。" };
      /* 已经上过的课留着（那是真实发生的），只把以后的排课改回我自己 */
      const self = s.teachers.find((x) => x.self)?.id;
      commit({
        teachers: s.teachers.filter((x) => x.id !== id),
        templates: s.templates.map((x) => (x.teacherId === id ? { ...x, teacherId: self } : x)),
        classes: s.classes.map((x) => (x.teacherId === id ? { ...x, teacherId: self } : x)),
      });
      return { ok: true };
    },

    addExpense(input) {
      commit({ expenses: [...get().s.expenses, { id: uid("e"), ...input }] });
    },
    removeExpense(id) {
      commit({ expenses: get().s.expenses.filter((x) => x.id !== id) });
    },
    addOtherIncome(input) {
      commit({ otherIncomes: [...get().s.otherIncomes, { id: uid("i"), ...input }] });
    },
    removeOtherIncome(id) {
      commit({ otherIncomes: get().s.otherIncomes.filter((x) => x.id !== id) });
    },
    addLead(input) {
      const check = get().ent.check("leads", get().s.leads.length);
      if (!check.ok) return { ok: false, reason: check.reason };
      const t = todayISO();
      commit({ leads: [...get().s.leads, { id: uid("ld"), createdAt: t, lastFollow: t, ...input }] });
      return { ok: true };
    },
    updateLead(id, patch) {
      commit({ leads: get().s.leads.map((l) => (l.id === id ? { ...l, ...patch, lastFollow: todayISO() } : l)) });
    },
    removeLead(id) {
      commit({ leads: get().s.leads.filter((l) => l.id !== id) });
    },
    addMaterial(input) {
      commit({ materials: [...get().s.materials, { id: uid("m"), createdAt: todayISO(), ...input }] });
    },
    updateMaterial(id, patch) {
      commit({ materials: get().s.materials.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
    },
    removeMaterial(id) {
      commit({ materials: get().s.materials.filter((m) => m.id !== id) });
    },
    toggleTodo(id) {
      commit({ todos: get().s.todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)) });
    },
    addTodo(input) {
      commit({ todos: [...get().s.todos, { id: uid("td"), done: false, ...input }] });
    },

    updateSettings(patch) {
      if (patch.teacherName !== undefined) {
        commit({ teachers: get().s.teachers.map((t) => (t.self ? { ...t, name: patch.teacherName! } : t)) });
      }
      commit({ settings: { ...get().s.settings, ...patch } });
    },
    saveCoinPile(coins, settledLessonIds = []) {
      const settled = new Set(settledLessonIds);
      commit({ settings: {
        ...get().s.settings,
        coinPile: coins.map((coin) => ({
          ...coin,
          position: { ...coin.position },
          rotation: { ...coin.rotation },
        })),
        pendingCoinDrops: get().s.settings.pendingCoinDrops.filter((drop) => !settled.has(drop.lessonId)),
      } });
    },
    replaceState(next, reason) {
      const s = normalizeState(next);
      s.settings = { ...s.settings, ...jarSettings(s, todayISO()) };
      set({ s, jarFeedback: { seq: get().jarFeedback.seq + 1, changes: [] } });
      persist(get, set);
      audited({ id: uid("a"), at: new Date().toISOString(), kind: reason, summary: reason === "data.import" ? "导入数据" : "重置数据", payload: {} });
    },
    requestImport(raw) {
      const preview = previewImport(get().s.settings, raw);
      set({ pendingImport: preview });
      return !!preview;
    },
    confirmImport() {
      const preview = get().pendingImport;
      if (!preview) return;
      set({ pendingImport: null });
      get().replaceState(preview.state, "data.import");
    },
    cancelImport: () => set({ pendingImport: null }),
    loadDemo() {
      get().replaceState(demoState(), "data.reset");
    },
    clearAll() {
      const keep = get().s.settings;
      get().replaceState({ ...emptyState(), settings: { ...keep, coinPile: [], pendingCoinDrops: [], onboarded: true } }, "data.reset");
    },
    setTier: (t) => set({ ent: createEntitlements(t) }),
  };
});

/* ---------- 便捷 selector ---------- */
export const useState_ = () => useStore((x) => x.s);
export const useRoute = () => useStore((x) => x.route);
