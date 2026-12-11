import { beforeEach, expect, it } from "vitest";
import { useStore } from "../src/store";
import { emptyState } from "../src/core/types";
import { todayISO } from "../src/core/date";

beforeEach(() => {
  const s = emptyState();
  s.courses = [{ id: "c1", name: "数学", price: 280, unitsPerLesson: 1 }, { id: "c2", name: "新课程", price: 300, unitsPerLesson: 1 }];
  s.students = [{ id: "s1", name: "张明", courseIds: ["c1"], note: "", createdAt: "2026-01-01", archived: false, sortOrder: 0 }];
  useStore.setState({ s, jarFeedback: { seq: 0, changes: [] } });
});

it("新加的固定课默认从今天起生效", () => {
  useStore.getState().addTemplate({ studentId: "s1", courseId: "c1", weekday: 6, time: "10:00" });
  expect(useStore.getState().s.templates[0]!.startDate).toBe(todayISO());
});

it("给学员排一门还没报的新课程，会把课程记到学员名下且不重复", () => {
  useStore.getState().addTemplate({ studentId: "s1", courseId: "c2", weekday: 6, time: "10:00" });
  useStore.getState().addTemplate({ studentId: "s1", courseId: "c2", weekday: 0, time: "10:00" });
  expect(useStore.getState().s.students[0]!.courseIds).toEqual(["c1", "c2"]);
});
