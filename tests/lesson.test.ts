import { describe, expect, it } from "vitest";
import { emptyState, normalizeState, type State } from "@/core/types";
import { createdDateOfId } from "@/core/id";
import { cancelLesson, completeLesson, copyFromLastWeek, lessonsOn, logLesson, suggestionsFor, undoLesson } from "@/core/lesson";
import { addDays, weekdayOf } from "@/core/date";

const TODAY = "2026-09-11"; // 周五

function base(): State {
  const s = emptyState();
  s.courses = [{ id: "c1", name: "数学", price: 280, unitsPerLesson: 1 }];
  s.students = [{ id: "s1", name: "张明", courseIds: ["c1"], note: "", createdAt: "2026-01-01", archived: false, sortOrder: 0 }];
  s.templates = [{ id: "tp1", studentId: "s1", courseId: "c1", weekday: weekdayOf(TODAY), time: "16:00", active: true }];
  return s;
}

describe("一节课的生命周期", () => {
  it("固定课表在当天生成一节虚拟的待上课", () => {
    const items = lessonsOn(base(), TODAY);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: "scheduled", virtual: true, templateId: "tp1", price: 280, units: 1 });
  });

  it("打卡把虚拟课落库为 done，并产生审计条目", () => {
    const s = base();
    const item = lessonsOn(s, TODAY)[0]!;
    const { lessons, audit } = completeLesson(s, item, "2026-09-11T08:00:00.000Z");
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ status: "done", source: "template", templateId: "tp1", doneAt: "2026-09-11T08:00:00.000Z" });
    expect(lessons[0]!.id).not.toMatch(/^tpl:/);
    expect(audit.kind).toBe("lesson.done");
    /* 落库后当天不再重复生成虚拟课 */
    const again = lessonsOn({ ...s, lessons }, TODAY);
    expect(again).toHaveLength(1);
    expect(again[0]!.virtual).toBeUndefined();
  });

  it("撤销模板课退回待上；撤销补记课直接删除", () => {
    const s = base();
    const done = completeLesson(s, lessonsOn(s, TODAY)[0]!).lessons;
    const s2 = { ...s, lessons: done };
    const r1 = undoLesson(s2, done[0]!.id)!;
    expect(r1.lessons[0]!.status).toBe("scheduled");
    expect(r1.audit.kind).toBe("lesson.undo");

    const logged = logLesson(s, { studentId: "s1", courseId: "c1", date: TODAY, time: "20:00" }).lessons;
    const r2 = undoLesson({ ...s, lessons: logged }, logged[0]!.id)!;
    expect(r2.lessons).toHaveLength(0);
  });

  it("没打卡的课不能撤销", () => {
    const s = base();
    const item = lessonsOn(s, TODAY)[0]!;
    expect(undoLesson(s, item.id)).toBeNull();
  });

  it("打卡时锁定单价，之后改课程价格不影响历史", () => {
    const s = base();
    const done = completeLesson(s, lessonsOn(s, TODAY)[0]!).lessons;
    const s2 = { ...s, lessons: done, courses: [{ ...s.courses[0]!, price: 999 }] };
    expect(lessonsOn(s2, TODAY)[0]!.price).toBe(280);
  });

  it("取消虚拟课会落库为 cancelled，当天不再生成", () => {
    const s = base();
    const { lessons } = cancelLesson(s, lessonsOn(s, TODAY)[0]!);
    const items = lessonsOn({ ...s, lessons }, TODAY);
    expect(items).toHaveLength(1);
    expect(items[0]!.status).toBe("cancelled");
  });

  it("从历史推断：连续两周同一时间上课就建议", () => {
    const s = base();
    s.templates = [];
    for (const w of [1, 2, 3]) {
      const date = addDays(TODAY, -7 * w);
      s.lessons.push({ id: `l${w}`, studentId: "s1", courseId: "c1", date, time: "16:00", status: "done", units: 1, price: 280, source: "backfill", createdAt: "" });
    }
    const sg = suggestionsFor(s, TODAY);
    expect(sg).toHaveLength(1);
    expect(sg[0]).toMatchObject({ studentId: "s1", time: "16:00", hits: 3 });
    /* 今天已经有这个学员的课就不再建议 */
    const withToday = logLesson(s, { studentId: "s1", courseId: "c1", date: TODAY, time: "16:00" }).lessons;
    expect(suggestionsFor({ ...s, lessons: withToday }, TODAY)).toHaveLength(0);
  });

  it("从上周复制：只复制没被取消的，且不重复", () => {
    const s = base();
    s.templates = [];
    const lastWeek = addDays(TODAY, -7);
    s.lessons.push({ id: "a", studentId: "s1", courseId: "c1", date: lastWeek, time: "16:00", status: "done", units: 1, price: 280, source: "manual", createdAt: "" });
    s.lessons.push({ id: "b", studentId: "s1", courseId: "c1", date: lastWeek, time: "18:00", status: "cancelled", units: 1, price: 280, source: "manual", createdAt: "" });
    const added = copyFromLastWeek(s, TODAY);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ date: TODAY, time: "16:00", status: "scheduled", source: "manual" });
    expect(copyFromLastWeek({ ...s, lessons: [...s.lessons, ...added] }, TODAY)).toHaveLength(0);
  });
});

describe("课时时长", () => {
  it("时长 = 课时数 × 每课时分钟（课程覆盖全局）", async () => {
    const { lessonMinutes, addMinutes } = await import("@/core/lesson");
    const s = base();
    s.settings.unitMinutes = 60;
    s.courses.push({ id: "c2", name: "物理", price: 150, unitsPerLesson: 2, unitMinutes: 45 });
    expect(lessonMinutes(s, { courseId: "c1", units: 1 })).toBe(60);
    expect(lessonMinutes(s, { courseId: "c2", units: 2 })).toBe(90);
    expect(addMinutes("16:00", 90)).toBe("17:30");
    expect(addMinutes("23:30", 60)).toBe("00:30");
  });
});

describe("排课与改期", () => {
  it("临时排课是 scheduled，打卡后变 done", async () => {
    const { scheduleLesson } = await import("@/core/lesson");
    const s = base();
    const { lessons, audit } = scheduleLesson(s, { studentId: "s1", courseId: "c1", date: TODAY, time: "20:00" });
    expect(lessons[0]).toMatchObject({ status: "scheduled", source: "manual", price: 280 });
    expect(audit.kind).toBe("lesson.schedule");
  });

  it("模板课改到别的日期：新日期出现，原日期留取消占位，不再重复生成", async () => {
    const { rescheduleLesson } = await import("@/core/lesson");
    const s = base();
    const item = lessonsOn(s, TODAY)[0]!;
    const next = addDays(TODAY, 1);
    const r = rescheduleLesson(s, item, { date: next, time: "10:00" })!;
    const s2 = { ...s, lessons: r.lessons };
    expect(lessonsOn(s2, next).map((l) => l.time)).toEqual(["10:00"]);
    const orig = lessonsOn(s2, TODAY);
    expect(orig).toHaveLength(1);
    expect(orig[0]!.status).toBe("cancelled");
    expect(orig[0]!.virtual).toBeUndefined();
  });

  it("同一天只改时间：不留占位", async () => {
    const { rescheduleLesson } = await import("@/core/lesson");
    const s = base();
    const r = rescheduleLesson(s, lessonsOn(s, TODAY)[0]!, { date: TODAY, time: "17:00" })!;
    const items = lessonsOn({ ...s, lessons: r.lessons }, TODAY);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ time: "17:00", status: "scheduled", templateId: "tp1" });
  });

  it("已打卡的课不能改期", async () => {
    const { rescheduleLesson } = await import("@/core/lesson");
    const s = base();
    const done = completeLesson(s, lessonsOn(s, TODAY)[0]!).lessons;
    expect(rescheduleLesson({ ...s, lessons: done }, done[0]!, { date: TODAY, time: "17:00" })).toBeNull();
  });
});

describe("改期到下周同一个星期几", () => {
  it("不会把那天本来的固定课顶掉", async () => {
    const { rescheduleLesson } = await import("@/core/lesson");
    const s = base();
    const nextWeek = addDays(TODAY, 7);
    const r = rescheduleLesson(s, lessonsOn(s, TODAY)[0]!, { date: nextWeek, time: "10:00" })!;
    const items = lessonsOn({ ...s, lessons: r.lessons }, nextWeek);
    expect(items).toHaveLength(2);
    expect(items.filter((l) => l.virtual)).toHaveLength(1);
  });
});

describe("固定课表生效起始日", () => {
  it("起始日之前不生成课，当天及之后才生成", () => {
    const s = base();
    s.templates = [{ ...s.templates[0]!, startDate: TODAY }];
    expect(lessonsOn(s, addDays(TODAY, -7))).toHaveLength(0);
    expect(lessonsOn(s, TODAY)).toHaveLength(1);
    expect(lessonsOn(s, addDays(TODAY, 7))).toHaveLength(1);
  });

  it("班课模板同样受起始日限制", () => {
    const s = base();
    s.classes = [{ id: "k1", name: "班", courseId: "c1", studentIds: ["s1"], deductOnAbsence: true, active: true }];
    s.templates = [{ id: "tpk", studentId: "", classId: "k1", courseId: "c1", weekday: weekdayOf(TODAY), time: "20:00", active: true, startDate: TODAY }];
    expect(lessonsOn(s, addDays(TODAY, -7))).toHaveLength(0);
    expect(lessonsOn(s, TODAY)).toHaveLength(1);
  });

  it("起始日之前已经打过卡的课仍然保留", () => {
    const s = base();
    const past = addDays(TODAY, -7);
    s.templates = [{ ...s.templates[0]!, startDate: TODAY }];
    s.lessons = [{ id: "l1", studentId: "s1", courseId: "c1", date: past, time: "16:00", status: "done", units: 1, price: 280, source: "template", templateId: "tp1", createdAt: "" }];
    expect(lessonsOn(s, past)).toHaveLength(1);
  });

  it("老存档：从 uid 里还原创建日作为起始日；还原不了的保持不限", () => {
    const created = new Date(2026, 11, 5, 15, 30).getTime();
    const id = `tp_${created.toString(36)}abc123`;
    expect(createdDateOfId(id)).toBe("2026-12-05");
    expect(createdDateOfId("tp1")).toBeUndefined();
    expect(createdDateOfId("tp_zzzzzzzzabc123")).toBeUndefined();
    const s = base();
    s.templates = [
      { id, studentId: "s1", courseId: "c1", weekday: 6, time: "10:00", active: true },
      { id: "tp1", studentId: "s1", courseId: "c1", weekday: 0, time: "10:00", active: true },
      { id: "tp_keep", studentId: "s1", courseId: "c1", weekday: 0, time: "11:00", active: true, startDate: "2026-01-01" },
    ];
    const n = normalizeState(s);
    expect(n.templates.map((t) => t.startDate)).toEqual(["2026-12-05", undefined, "2026-01-01"]);
    expect(lessonsOn(n, "2026-11-28").filter((l) => l.templateId === id)).toHaveLength(0);
    expect(lessonsOn(n, "2026-12-05").filter((l) => l.templateId === id)).toHaveLength(1);
  });
});
